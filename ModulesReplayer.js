import ModulesLogger, { LOG_VERSION } from "./ModulesLogger.js";

/**
 * @typedef {Object} ReplayerCallbacks
 * @property {( ) => void} [onStateChange] - log loaded or cleared, play, pause, restart, end
 */

/**
 * Replays a log of ModulesLogger in a ModulesRegistry, synced: every peer of the instance sees it.
 *
 * Each event goes through the module input ( applied here as if received ) then its output ( sent ).
 * The clock runs on requestAnimationFrame, scaled by speed; no rewind: restart( ) puts the modules
 * back in their snapshot state ( modules created by the log removed, missing ones added ) and the
 * clock at 0, paused. Modules the log never touches are left as they are.
 */
export default class ModulesReplayer {
	static maxFrameTime = 250; /// ms, clock step cap: a hidden tab does not burst on return

	#modulesRegistry;

	/** @type {import( "./ModulesLogger.js" ).Log|undefined} */
	#log;
	#createdUUIDs = new Set( ); /// added by the log, absent from the snapshot

	#clock = 0; /// ms, log time
	#index = 0; /// next event
	#playing = false;
	#started = false; /// snapshot applied since load / restart
	#speed = 1;
	#loop = false;

	#frame; /// requestAnimationFrame id
	#lastTime = 0;
	#missingUUIDs = new Set( ); /// warned once
	#callbacks = { };
	#canPlay = ( ) => true;

	/**
	 * @param {import( "./SyncModules/Core/ModulesRegistry.js" ).default} modulesRegistry
	 */
	constructor ( modulesRegistry ) {
		this.#modulesRegistry = modulesRegistry;
	}

	/**
	 * @param {( ) => boolean} canPlay - checked by play( ) and restart( ), ex: no replay while recording
	 */
	setCanPlay ( canPlay ) {
		this.#canPlay = canPlay;
	}

	/** @param {ReplayerCallbacks} callbacks */
	setCallbacks ( callbacks ) {
		this.#callbacks = callbacks;
	}

	/** @returns {boolean} */
	get hasLog ( ) {
		return this.#log !== undefined;
	}

	/** @returns {boolean} */
	get playing ( ) {
		return this.#playing;
	}

	/** @returns {boolean} every event applied */
	get ended ( ) {
		return this.hasLog && this.#index >= this.#log.events.length && this.#clock >= this.duration;
	}

	/** @returns {number} ms */
	get clock ( ) {
		return this.#clock;
	}

	/** @returns {number} ms, 0 without log */
	get duration ( ) {
		return this.#log?.duration ?? 0;
	}

	/** @returns {number} */
	get eventsCount ( ) {
		return this.#log?.events.length ?? 0;
	}

	/** @returns {number} applied events */
	get eventIndex ( ) {
		return this.#index;
	}

	/** @returns {number} clock rate, 1 is real time */
	get speed ( ) {
		return this.#speed;
	}

	/** @param {number} speed - > 0 */
	set speed ( speed ) {
		if ( speed > 0 ) {
			this.#speed = speed;
		}
	}

	/** @returns {boolean} restart and play at the end */
	get loop ( ) {
		return this.#loop;
	}

	/** @param {boolean} loop */
	set loop ( loop ) {
		this.#loop = Boolean( loop );
	}

	/**
	 * Replaces the log, paused at 0. Nothing is applied before play( ) or restart( ).
	 * @param {import( "./ModulesLogger.js" ).Log} log
	 * @returns {boolean} false if the log is invalid ( nothing changes )
	 */
	load ( log ) {
		if ( !ModulesReplayer.isLog( log ) ) {
			console.warn( "ModulesReplayer.load - invalid log" );
			return false;
		}
		if ( log.version > LOG_VERSION ) {
			console.warn( `ModulesReplayer.load - log version ${ log.version } is newer than ${ LOG_VERSION }` );
		}

		this.#stopFrames( );
		this.#playing = false;

		const events = [ ...log.events ].sort( ( a, b ) => a.t - b.t );
		const duration = Math.max( log.duration ?? 0, events.at( -1 )?.t ?? 0 );
		this.#log = { ...log, duration, events };

		const snapshotUUIDs = new Set( log.snapshot.modules.map( ( { UUID } ) => UUID ) );
		const registryCommands = this.#modulesRegistry.commands;
		this.#createdUUIDs = new Set( );
		for ( const { moduleUUID, change, data } of events ) {
			if ( moduleUUID == this.#modulesRegistry.UUID && change == registryCommands.addModule
				&& !snapshotUUIDs.has( data?.UUID ) ) {
				this.#createdUUIDs.add( data.UUID );
			}
		}

		this.#reset( );
		this.#callbacks.onStateChange?.( );
		return true;
	}

	/**
	 * Asks the user for a json file and loads it.
	 * @returns {Promise<boolean>} false if no file, unreadable or invalid
	 */
	loadFile ( ) {
		return new Promise( ( resolve ) => {
			const input = document.createElement( "input" );
			input.type = "file";
			input.accept = ".json,application/json";
			input.addEventListener( "change", async ( ) => {
				const file = input.files?.[ 0 ];
				if ( file === undefined ) {
					resolve( false );
					return;
				}

				try {
					resolve( this.load( JSON.parse( await file.text( ) ) ) );
				} catch ( error ) {
					console.warn( `ModulesReplayer.loadFile - ${ file.name } is not json`, error );
					resolve( false );
				}
			} );
			input.addEventListener( "cancel", ( ) => resolve( false ) );
			input.click( );
		} );
	}

	/**
	 * Drops the log, pausing. The modules stay as they are.
	 */
	clear ( ) {
		this.#stopFrames( );
		this.#playing = false;
		this.#log = undefined;
		this.#createdUUIDs = new Set( );
		this.#reset( );
		this.#callbacks.onStateChange?.( );
	}

	/**
	 * Plays from the clock. Applies the snapshot first if not done since load / restart,
	 * restarts if ended.
	 * @returns {boolean} false if no log, already playing or refused by canPlay
	 */
	play ( ) {
		if ( !this.hasLog || this.#playing || !this.#canPlay( ) ) {
			return false;
		}

		if ( !this.#started || this.ended ) {
			this.#restart( );
		}

		this.#playing = true;
		this.#lastTime = performance.now( );
		this.#frame = requestAnimationFrame( ( time ) => this.#tick( time ) );
		this.#callbacks.onStateChange?.( );
		return true;
	}

	pause ( ) {
		if ( !this.#playing ) {
			return;
		}

		this.#stopFrames( );
		this.#playing = false;
		this.#callbacks.onStateChange?.( );
	}

	/**
	 * Paused, clock at 0, modules back in their snapshot state ( synced ).
	 * @returns {boolean} false if no log or refused by canPlay
	 */
	restart ( ) {
		if ( !this.hasLog || !this.#canPlay( ) ) {
			return false;
		}

		this.#stopFrames( );
		this.#playing = false;
		this.#restart( );
		this.#callbacks.onStateChange?.( );
		return true;
	}

	/**
	 * Clock at 0, snapshot applied.
	 */
	#restart ( ) {
		this.#reset( );
		this.#applySnapshot( );
		this.#started = true;
	}

	#reset ( ) {
		this.#clock = 0;
		this.#index = 0;
		this.#started = false;
		this.#missingUUIDs.clear( );
	}

	/**
	 * Removes the modules created by the log, adds the missing snapshot modules, then sets the
	 * state of every snapshot module ( all exist first: states reference other modules ).
	 */
	#applySnapshot ( ) {
		const registry = this.#modulesRegistry;

		for ( const UUID of this.#createdUUIDs ) {
			if ( registry.getModule( UUID ) !== undefined ) {
				this.#apply( registry, registry.commands.removeModule, { UUID } );
			}
		}

		const { modules } = this.#log.snapshot;
		for ( const { UUID, type, state } of modules ) {
			if ( registry.getModule( UUID ) === undefined ) {
				this.#apply( registry, registry.commands.addModule, { type, UUID, label: state?.label } );
			}
		}

		for ( const { UUID, state } of modules ) {
			const module = registry.getModule( UUID );
			if ( module !== undefined ) {
				this.#apply( module, module.commands.setState, state );
			}
		}
	}

	/**
	 * @param {DOMHighResTimeStamp} time
	 */
	#tick ( time ) {
		if ( !this.#playing ) {
			return;
		}

		const frameTime = Math.min( Math.max( time - this.#lastTime, 0 ), ModulesReplayer.maxFrameTime );
		this.#lastTime = time;
		this.#clock = Math.min( this.#clock + frameTime * this.#speed, this.duration );

		const events = this.#log.events;
		while ( this.#index < events.length && events[ this.#index ].t <= this.#clock ) {
			this.#applyEvent( events[ this.#index ] );
			++this.#index;
		}

		if ( this.ended ) {
			/// an empty log would restart ( send the snapshot ) every frame
			if ( this.#loop && this.duration > 0 ) {
				this.#restart( );
			} else {
				this.#playing = false;
				this.#frame = undefined;
				this.#callbacks.onStateChange?.( );
				return;
			}
		}

		this.#frame = requestAnimationFrame( ( time ) => this.#tick( time ) );
	}

	/**
	 * @param {import( "./ModulesLogger.js" ).LogEvent} event
	 */
	#applyEvent ( { moduleUUID, change, data } ) {
		const module = this.#modulesRegistry.getModule( moduleUUID );
		if ( module === undefined ) {
			if ( !this.#missingUUIDs.has( moduleUUID ) ) {
				this.#missingUUIDs.add( moduleUUID );
				console.warn( `ModulesReplayer - module ${ moduleUUID } is missing, its events are skipped` );
			}
			return;
		}

		this.#apply( module, change, data );
	}

	/**
	 * Applies a command here as if received, then sends it.
	 * @param {import( "./SyncModules/Core/ModuleCore.js" ).default} module
	 * @param {string} command
	 * @param {Object} data - copied: the log is replayed again on loop / restart
	 */
	#apply ( module, command, data ) {
		module.input( module.encode( command, ModulesLogger.copy( data ) ) );
		module.output( command, ModulesLogger.copy( data ) );
	}

	#stopFrames ( ) {
		if ( this.#frame !== undefined ) {
			cancelAnimationFrame( this.#frame );
			this.#frame = undefined;
		}
	}

	/**
	 * Shape check of a parsed log.
	 * @param {*} log
	 * @returns {boolean}
	 */
	static isLog ( log ) {
		return typeof log?.version == "number"
			&& Array.isArray( log.snapshot?.modules )
			&& Array.isArray( log.events )
			&& log.events.every( event => typeof event?.t == "number" && typeof event.moduleUUID == "string"
				&& typeof event.change == "string" );
	}
}
