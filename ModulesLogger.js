/**
 * Log format version, written in saved files.
 * @type {number}
 */
export const LOG_VERSION = 1;

/**
 * One recorded change.
 * @typedef {Object} LogEvent
 * @property {number} t - ms since the start of the recording
 * @property {string} moduleUUID
 * @property {string} change - command of the module ( same data as the command )
 * @property {Object} data - copy of the change data
 */

/**
 * State of one module at the start of the recording.
 * @typedef {Object} ModuleSnapshot
 * @property {string} UUID
 * @property {string} type
 * @property {Object} state - module getState( )
 */

/**
 * State of the registry and of every module at the start of the recording.
 * @typedef {Object} LogSnapshot
 * @property {{ modulesData: Array<{ UUID: string, type: string }> }} registry - registry getState( )
 * @property {ModuleSnapshot[]} modules - every module but the registry
 */

/**
 * A recording, saved as is in json files.
 * @typedef {Object} Log
 * @property {number} version - LOG_VERSION
 * @property {string} recordedAt - ISO date of the start of the recording
 * @property {number} duration - ms
 * @property {LogSnapshot} snapshot
 * @property {LogEvent[]} events - by time
 */

/**
 * @typedef {Object} LoggerCallbacks
 * @property {( ) => void} [onStateChange] - recording started, stopped or log cleared
 */

/**
 * Records every change of the modules of a ModulesRegistry, with its time.
 *
 * record( ) takes a snapshot of the registry and of every module, then listens to commands.any on
 * every module ( the registry included ), current and added while recording.
 * Only changes that are commands of their module are kept: local changes ( ObjectModule.changes,
 * PingModule.changes ) cannot be replayed and follow from recorded commands.
 */
export default class ModulesLogger {
	#modulesRegistry;

	#recording = false;
	#startTime = 0; /// performance.now( ) at record( )
	#recordedAt;
	#duration = 0;
	#snapshot;
	#events = [ ];

	#unsubscribes = new Map( ); /// module UUID -> unsubscribe of its any callback
	#registryUnsubscribes = [ ];
	#callbacks = { };
	#canRecord = ( ) => true;

	/**
	 * @param {import( "./SyncModules/Core/ModulesRegistry.js" ).default} modulesRegistry
	 */
	constructor ( modulesRegistry ) {
		this.#modulesRegistry = modulesRegistry;
	}

	/**
	 * @param {( ) => boolean} canRecord - checked by record( ), ex: no recording while a replay plays
	 */
	setCanRecord ( canRecord ) {
		this.#canRecord = canRecord;
	}

	/** @param {LoggerCallbacks} callbacks */
	setCallbacks ( callbacks ) {
		this.#callbacks = callbacks;
	}

	/** @returns {boolean} */
	get recording ( ) {
		return this.#recording;
	}

	/** @returns {number} ms, recording time while recording, else duration of the log */
	get time ( ) {
		return this.#recording ? performance.now( ) - this.#startTime : this.#duration;
	}

	/** @returns {number} */
	get eventsCount ( ) {
		return this.#events.length;
	}

	/** @returns {boolean} a stopped recording is held */
	get hasLog ( ) {
		return !this.#recording && this.#snapshot !== undefined;
	}

	/**
	 * The stopped recording, undefined while recording or when none. Do not modify.
	 * @returns {Log|undefined}
	 */
	get log ( ) {
		if ( !this.hasLog ) {
			return;
		}

		return {
			version: LOG_VERSION,
			recordedAt: this.#recordedAt,
			duration: this.#duration,
			snapshot: this.#snapshot,
			events: this.#events,
		};
	}

	/**
	 * Starts a new recording, dropping the previous one.
	 * @returns {boolean} false if already recording or refused by canRecord
	 */
	record ( ) {
		if ( this.#recording || !this.#canRecord( ) ) {
			return false;
		}

		const registry = this.#modulesRegistry;

		this.#events = [ ];
		this.#duration = 0;
		this.#recordedAt = new Date( ).toISOString( );
		this.#snapshot = this.#takeSnapshot( );

		for ( const module of registry.modules.values( ) ) {
			this.#subscribe( module );
		}
		this.#registryUnsubscribes.push(
			registry.setOnChange( registry.commands.addModule,
				( { UUID } ) => this.#subscribe( registry.getModule( UUID ) )
			),
			registry.setOnChange( registry.commands.removeModule,
				( { UUID } ) => this.#unsubscribe( UUID )
			),
		);

		this.#startTime = performance.now( );
		this.#recording = true;
		this.#callbacks.onStateChange?.( );
		return true;
	}

	/**
	 * Stops the recording, the log is kept.
	 */
	stop ( ) {
		if ( !this.#recording ) {
			return;
		}

		this.#duration = performance.now( ) - this.#startTime;
		this.#recording = false;

		this.#registryUnsubscribes.forEach( unsubscribe => unsubscribe( ) );
		this.#registryUnsubscribes = [ ];
		for ( const UUID of [ ...this.#unsubscribes.keys( ) ] ) {
			this.#unsubscribe( UUID );
		}

		this.#callbacks.onStateChange?.( );
	}

	/**
	 * Drops the log, stopping the recording.
	 */
	clear ( ) {
		this.stop( );
		this.#events = [ ];
		this.#duration = 0;
		this.#recordedAt = undefined;
		this.#snapshot = undefined;
		this.#callbacks.onStateChange?.( );
	}

	/**
	 * Downloads the log as a json file.
	 * @param {string} [fileName] - from the recording date if omitted
	 * @returns {boolean} false if there is no log
	 */
	save ( fileName ) {
		const log = this.log;
		if ( log === undefined ) {
			return false;
		}

		fileName ??= `syncmodules-log-${ log.recordedAt.replace( /[:.]/g, "-" ) }.json`;

		const blob = new Blob( [ JSON.stringify( log ) ], { type: "application/json" } );
		const url = URL.createObjectURL( blob );
		const link = document.createElement( "a" );
		link.href = url;
		link.download = fileName;
		link.click( );
		URL.revokeObjectURL( url );

		return true;
	}

	/**
	 * @returns {LogSnapshot}
	 */
	#takeSnapshot ( ) {
		const registry = this.#modulesRegistry;
		const modules = [ ];
		for ( const module of registry.modules.values( ) ) {
			if ( module === registry ) {
				continue;
			}

			modules.push( { UUID: module.UUID, type: module.type, state: ModulesLogger.copy( module.getState( ) ) } );
		}

		return { registry: ModulesLogger.copy( registry.getState( ) ), modules };
	}

	/**
	 * Listens to every change of a module.
	 * @param {import( "./SyncModules/Core/ModuleCore.js" ).default} [module]
	 */
	#subscribe ( module ) {
		if ( module === undefined || this.#unsubscribes.has( module.UUID ) ) {
			return;
		}

		const commands = Object.values( module.commands );
		const unsubscribe = module.setOnChange( module.commands.any, ( data, change ) => {
			if ( commands.includes( change ) ) {
				this.#addEvent( module.UUID, change, data );
			}
		} );
		this.#unsubscribes.set( module.UUID, unsubscribe );
	}

	/** @param {string} UUID */
	#unsubscribe ( UUID ) {
		this.#unsubscribes.get( UUID )?.( );
		this.#unsubscribes.delete( UUID );
	}

	/**
	 * @param {string} moduleUUID
	 * @param {string} change
	 * @param {Object} data
	 */
	#addEvent ( moduleUUID, change, data ) {
		const t = performance.now( ) - this.#startTime;
		this.#events.push( { t, moduleUUID, change, data: ModulesLogger.copy( data ) } );
	}

	/**
	 * Deep copy: change data can be the module's own objects, modified later.
	 * @param {*} data
	 * @returns {*}
	 */
	static copy ( data ) {
		try {
			return structuredClone( data );
		} catch ( error ) {
			return JSON.parse( JSON.stringify( data ) );
		}
	}
}
