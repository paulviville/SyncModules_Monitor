import ClientNetwork from "./ClientNetwork.js";
import ModulesRegistry, { uuid } from "./SyncModules/index.js";
import ViewsRegistry from "./SyncModulesViews/index.js";
import SceneController from "./SceneController.js";

const SCOPES = {
	SYSTEM: "SYSTEM",
	INSTANCE: "INSTANCE",
	MODULE: "MODULE",
};
const INSTANCE_COMMANDS = {
	INSTANCE_LIST: "INSTANCE_LIST",
	INSTANCE_ADD: "INSTANCE_ADD",
	INSTANCE_REMOVE: "INSTANCE_REMOVE",
	INSTANCE_JOIN: "INSTANCE_JOIN",
	INSTANCE_LEAVE: "INSTANCE_LEAVE",
	INSTANCE_CLEAR: "INSTANCE_CLEAR",
	OWNERSHIP: "OWNERSHIP", /// declare the ownership of a module
}

/// always exists on the server, joined on connection
const DEFAULT_INSTANCE_UUID = "00000000-0000-0000-0000-000000000000";

/**
 * @typedef {Object} InstanceCallbacks
 * @property {( instancesList: string[] ) => void} [onInstancesList] - instances on the server
 * @property {( instanceUUID: string|undefined ) => void} [onInstanceChange] - joined instance, undefined when none
 */

/**
 * Client of SyncModules_Server: the modules, their views and the instance they are shared in.
 *
 * Owned modules ( created here, like the camera ) belong to this client: they are sent when joining an
 * instance, removed from it when leaving, and sent again if another peer removes them.
 * Modules of the other peers are only kept while in the instance.
 */
export default class ClientManager {
	#UUID = uuid( );
	#clientNetwork = new ClientNetwork( );
	#modulesRegistry;
	#viewsRegistry;
	#sceneController;
	#modulesOwned = new Set( ); /// UUIDs
	#cameraModule;
	#sendFn;

	#instanceUUID; /// joined instance
	#preferredInstanceUUID = DEFAULT_INSTANCE_UUID; /// joined on connection
	#joinOnList = false; /// join on the first INSTANCE_LIST after connection
	#instancesList = [ ];
	#instanceCallbacks = { };

	constructor ( ) {
		this.#sendFn = this.#clientNetwork.send;

		const viewport = document.getElementById( 'viewport' );
		this.#sceneController = new SceneController( viewport );
		this.#modulesRegistry = new ModulesRegistry(
			( payload ) => this.#sendModulePayload( payload )
		);
		this.#viewsRegistry = new ViewsRegistry( this.#modulesRegistry );
		this.#sceneController.scene.add( this.#viewsRegistry );
		this.#sceneController.startRender( );

		/// a module removed here ( GUI delete button ) is not owned anymore
		this.#modulesRegistry.setOnChange( this.#modulesRegistry.commands.removeModule,
			( { UUID } ) => this.#modulesOwned.delete( UUID )
		);

		const cameraModule = this.addModule( "CameraModule", true, true, false );
		this.#sceneController.controls.setModule( cameraModule );
		this.#cameraModule = cameraModule;

		this.#clientNetwork.setCallbacks( {
			onOpen: ( ) => {
				this.#joinOnList = true;
				this.#sendFn( JSON.stringify( { UUID: this.#UUID } ) );
				/// the server answers with INSTANCE_LIST, the preferred instance is joined then
			},
			onClose: ( ) => {
				this.#setInstance( undefined );
				this.#setInstancesList( [ ] );
			},
			onMessage: ( message ) => this.#onMessage( message ),
		} );

		this.#sceneController.setCallbacks( {
			addModule: ( type, visible = true, own = true ) => {
				return this.addModule( type, true, own, visible );
			},
			getView: ( module ) => {
				return this.#viewsRegistry.getView( module.UUID );
			},
			getModule: ( moduleUUID ) => {
				return this.#modulesRegistry.getModule( moduleUUID );
			},
			removeModule: ( moduleUUID ) => {
				this.removeModule( moduleUUID, true );
			},
			getCameraModule: ( ) => {
				return this.#cameraModule;
			}
		} );
	}

	/**
	 * @param {string} [url]
	 * @param {string} [port]
	 */
	connect ( url = "ws://localhost", port = "3000" ) {
		this.#clientNetwork.connect( url, port );
	}

	disconnect ( ) {
		this.#clientNetwork.disconnect( );
	}

	/// Debug
	get clientNetwork ( ) {
		return this.#clientNetwork;
	}

	/** @returns {ModulesRegistry} */
	get modulesRegistry ( ) {
		return this.#modulesRegistry;
	}

	/** @returns {ViewsRegistry} */
	get viewsRegistry ( ) {
		return this.#viewsRegistry;
	}

	/** @returns {string} */
	get UUID ( ) {
		return this.#UUID;
	}

	/** @returns {string|undefined} joined instance */
	get instanceUUID ( ) {
		return this.#instanceUUID;
	}

	/** @returns {string[]} instances on the server */
	get instancesList ( ) {
		return [ ...this.#instancesList ];
	}

	/** @param {InstanceCallbacks} callbacks */
	setInstanceCallbacks ( callbacks ) {
		this.#instanceCallbacks = callbacks;
	}

	/**
	 * Joins an instance, leaving the current one. Joined on connection if not connected.
	 * @param {string} instanceUUID
	 */
	joinInstance ( instanceUUID ) {
		this.#preferredInstanceUUID = instanceUUID;
		if ( !this.#clientNetwork.connected || instanceUUID == this.#instanceUUID ) {
			return;
		}

		this.leaveInstance( );

		this.#sendSystem( INSTANCE_COMMANDS.INSTANCE_JOIN, { instanceUUID, userUUID: this.#UUID } );
		this.#setInstance( instanceUUID );

		/// the server sends the instance state, this client sends its own modules
		for ( const state of this.#bufferizeRegistryState( ) ) {
			this.#sendModulePayload( state );
		}
	}

	/**
	 * Leaves the current instance: owned modules are removed from it, the others are dropped here.
	 */
	leaveInstance ( ) {
		const instanceUUID = this.#instanceUUID;
		if ( instanceUUID === undefined ) {
			return;
		}

		const registry = this.#modulesRegistry;
		for ( const UUID of this.#modulesOwned ) {
			this.#sendModulePayload( registry.encode( registry.commands.removeModule, { UUID } ) );
		}
		this.#sendSystem( INSTANCE_COMMANDS.INSTANCE_LEAVE, { instanceUUID, userUUID: this.#UUID } );
		this.#setInstance( undefined );
	}

	/**
	 * @param {string} [instanceUUID] - random if omitted
	 * @returns {string} instanceUUID
	 */
	addInstance ( instanceUUID = uuid( ) ) {
		this.#sendSystem( INSTANCE_COMMANDS.INSTANCE_ADD, { instanceUUID } );
		return instanceUUID;
	}

	/**
	 * Removes an instance from the server, its users leave it.
	 * @param {string} instanceUUID
	 */
	removeInstance ( instanceUUID ) {
		this.#sendSystem( INSTANCE_COMMANDS.INSTANCE_REMOVE, { instanceUUID } );
	}

	/**
	 * Removes every module of an instance. Owned modules of connected peers come back.
	 * @param {string} [instanceUUID] - joined instance if omitted
	 */
	clearInstance ( instanceUUID = this.#instanceUUID ) {
		if ( instanceUUID === undefined ) {
			return;
		}

		this.#sendSystem( INSTANCE_COMMANDS.INSTANCE_CLEAR, { instanceUUID } );
	}

	/**
	 * @param {string} type
	 * @param {boolean} [sync]
	 * @param {boolean} [own]
	 * @param {boolean} [view] - false hides the view
	 * @returns {import( "./SyncModules/Core/ModuleCore.js" ).default|undefined}
	 */
	addModule ( type, sync = false, own = false, view = true ) {
		const UUID = uuid( );
		const module = this.#modulesRegistry.addModule( type, UUID, sync );

		if ( !view ) {
			const moduleView = this.#viewsRegistry.getView( UUID );
			if ( moduleView )
				moduleView.visible = false;
		}

		if ( own ) {
			this.#modulesOwned.add( UUID );
		}

		return module;
	}

	/**
	 * @param {string} moduleUUID
	 * @param {boolean} [sync]
	 */
	removeModule ( moduleUUID, sync = false ) {
		this.#modulesOwned.delete( moduleUUID );
		this.#modulesRegistry.removeModule( moduleUUID, sync );
	}

	beforeUnload ( event ) {
		this.#modulesOwned.forEach( moduleUUID => this.removeModule( moduleUUID, true ) );
	}

	get sceneController ( ) {
		return this.#sceneController;
	}

	get cameraModule ( ) {
		return this.#cameraModule;
	}

	/**
	 * @param {string} scope
	 * @param {Object} payload
	 * @returns {string}
	 */
	#createMessage ( scope, payload ) {
		const messageData = {
			scope,
			senderUUID: this.#UUID,
			payload,
		};

		return JSON.stringify( messageData );
	}

	/**
	 * @param {string} command
	 * @param {Object} data
	 */
	#sendSystem ( command, data ) {
		this.#sendFn( this.#createMessage( SCOPES.SYSTEM, { command, data } ) );
	}

	/**
	 * Module payloads only reach the server while in an instance.
	 * @param {Object} payload
	 */
	#sendModulePayload ( payload ) {
		if ( this.#instanceUUID === undefined ) {
			return;
		}

		this.#sendFn( this.#createMessage( SCOPES.MODULE, payload ) );
	}

	/** @param {string} message */
	#onMessage ( message ) {
		let messageData;
		try {
			messageData = JSON.parse( message );
		} catch ( error ) {
			console.warn( `ClientManager - message is not JSON, ignored` );
			return;
		}

		const { scope, payload } = messageData ?? { };
		switch ( scope ) {
			case SCOPES.SYSTEM:
				this.#onSystemMessage( payload );
				break;
			case SCOPES.MODULE:
				this.#onModuleMessage( payload );
				break;
		}
	}

	/** @param {{ command: string, data: Object }} payload */
	#onSystemMessage ( payload ) {
		const { command, data } = payload ?? { };

		if ( command == INSTANCE_COMMANDS.INSTANCE_LIST ) {
			/// older servers send the bare list on connection
			const instancesList = Array.isArray( data ) ? data : data?.instancesList ?? [ ];
			this.#setInstancesList( instancesList );
		}
	}

	/** @param {Object} payload */
	#onModuleMessage ( payload ) {
		const { moduleUUID, command, data } = payload ?? { };
		const registry = this.#modulesRegistry;

		/// owned modules stay: removed by another peer or a clear, they are sent again
		if ( moduleUUID == registry.UUID && command == registry.commands.removeModule && this.#modulesOwned.has( data?.UUID ) ) {
			this.#announceModule( registry.getModule( data.UUID ) );
			return;
		}

		registry.getModule( moduleUUID )?.input( payload );
	}

	/**
	 * Sends ADD_MODULE and the state of a module.
	 * @param {import( "./SyncModules/Core/ModuleCore.js" ).default} [module]
	 */
	#announceModule ( module ) {
		if ( module === undefined ) {
			return;
		}

		const registry = this.#modulesRegistry;
		this.#sendModulePayload( registry.encode( registry.commands.addModule, { type: module.type, UUID: module.UUID } ) );
		this.#sendModulePayload( module.outputState( ) );
	}

	/** @param {string[]} instancesList */
	#setInstancesList ( instancesList ) {
		this.#instancesList = [ ...instancesList ];
		this.#instanceCallbacks.onInstancesList?.( this.instancesList );

		/// the joined instance was removed
		if ( this.#instanceUUID !== undefined && !instancesList.includes( this.#instanceUUID ) ) {
			this.#setInstance( undefined );
		}

		/// first list after connection: join the preferred instance, or the default one
		if ( this.#joinOnList && this.#clientNetwork.connected ) {
			this.#joinOnList = false;
			const instanceUUID = instancesList.includes( this.#preferredInstanceUUID ) ? this.#preferredInstanceUUID : DEFAULT_INSTANCE_UUID;
			if ( instancesList.includes( instanceUUID ) ) {
				this.joinInstance( instanceUUID );
			}
		}
	}

	/**
	 * Sets the joined instance; leaving one drops the modules of the other peers.
	 * @param {string|undefined} instanceUUID
	 */
	#setInstance ( instanceUUID ) {
		if ( instanceUUID === this.#instanceUUID ) {
			return;
		}

		if ( this.#instanceUUID !== undefined ) {
			this.#dropPeerModules( );
		}

		this.#instanceUUID = instanceUUID;
		this.#instanceCallbacks.onInstanceChange?.( instanceUUID );
	}

	/**
	 * Removes, here only, every module this client does not own.
	 */
	#dropPeerModules ( ) {
		const registry = this.#modulesRegistry;
		for ( const UUID of [ ...registry.modules.keys( ) ] ) {
			if ( UUID != registry.UUID && !this.#modulesOwned.has( UUID ) ) {
				registry.removeModule( UUID );
			}
		}
	}

	/**
	 * SET_STATE payloads of the registry and of every module, sent when joining.
	 * @returns {Object[]}
	 */
	#bufferizeRegistryState ( ) {
		const stateBuffer = [ ];
		for ( const module of this.#modulesRegistry.modules.values( ) ) {
			stateBuffer.push( module.outputState( ) );
		}
		return stateBuffer;
	}
}
