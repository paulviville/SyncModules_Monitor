import GUI from './three/libs/lil-gui.module.min.js';

import GUIRegistry from './SyncModulesTUI/index.js';
import { ModuleTypes, uuid } from './SyncModules/index.js';
import GLBImportController from './SyncModulesViews/Controllers/GLBImportController.js';

const sidebar = document.getElementById('sidebar');

/**
 * @typedef {Object} InstanceActions
 * @property {( instanceUUID: string ) => void} join
 * @property {( ) => void} leave
 * @property {( ) => void} add - creates a new instance
 * @property {( instanceUUID: string ) => void} remove
 * @property {( instanceUUID: string ) => void} clear
 */

/**
 * Sidebar: connection, instances, module creation and one folder per module ( GUIRegistry ).
 */
export default class GUIController {
	#gui = new GUI( {
		container: sidebar,
		autoPlace: false,
	} );

	#moduleRegistry;
	#guiRegistry;
	#panels = {

	}
	#connection = {
		folder: undefined,
		controllers: {

		},
		//url: "wss://icos.univ-reims.fr",
		//port: "443",
		url: "ws://localhost",
		port: "3000",
		connect: ( ) => { this.#handleConnection( ) },
		disconnect: ( ) => { this.#handleDisconnection( ) },
	}
	#networkCallbacks = { };

	#instance = {
		folder: undefined,
		controllers: {

		},
		joined: "none",
		selected: "",
		join: ( ) => { this.#instanceActions.join?.( this.#instance.selected ) },
		leave: ( ) => { this.#instanceActions.leave?.( ) },
		new: ( ) => { this.#instanceActions.add?.( ) },
		remove: ( ) => { this.#instanceActions.remove?.( this.#instance.selected ) },
		clear: ( ) => { this.#instanceActions.clear?.( this.#instance.selected ) },
	}
	/** @type {Partial<InstanceActions>} */
	#instanceActions = { };

	constructor ( ) {
		this.#addConnectionPanel( );
		this.#addInstancePanel( );
	}

	#addConnectionPanel ( ) {
		this.#connection.folder = this.#gui.addFolder( "Connection Controls");
		this.#connection.folder.add( this.#connection, "url" );
		this.#connection.folder.add( this.#connection, "port" );
		const connectController = this.#connection.folder.add( this.#connection, "connect" );
		const disconnectController = this.#connection.folder.add( this.#connection, "disconnect" );
		connectController.listen( );
		disconnectController.listen( );
		this.#connection.controllers.connect = connectController;
		this.#connection.controllers.disconnect = disconnectController;
	}

	#addInstancePanel ( ) {
		const folder = this.#gui.addFolder( "Instances" );
		this.#instance.folder = folder;

		const controllers = this.#instance.controllers;
		controllers.joined = folder.add( this.#instance, "joined" ).disable( );
		controllers.selected = folder.add( this.#instance, "selected", [ ] ).name( "instance" );
		controllers.join = folder.add( this.#instance, "join" );
		controllers.leave = folder.add( this.#instance, "leave" );
		controllers.new = folder.add( this.#instance, "new" ).name( "new instance" );
		controllers.remove = folder.add( this.#instance, "remove" ).name( "remove instance" );
		controllers.clear = folder.add( this.#instance, "clear" ).name( "clear instance" );
	}

	#addModulesPanel ( ) {

	}

	#addModulesControlPanel ( ) {
		this.#panels.modulesControls = this.#gui.addFolder( "Modules Controls");

		const moduleTypesOptions = ModuleTypes.list;
		const selectedType = { type: moduleTypesOptions[ 0 ] }
		this.#panels.modulesControls.add( selectedType, "type", moduleTypesOptions );
		this.#panels.modulesControls.add( { addModule: ( ) => {
			this.#moduleRegistry.addModule( selectedType.type, uuid( ), true );
		} }, "addModule" );

		const glbImport = {
			mode: "split",
			importGLB: ( ) => this.#importGLB( glbImport.mode ),
		};
		this.#panels.modulesControls.add( glbImport, "mode", [ "split", "one mesh" ] ).name( "glb mode" );
		this.#panels.modulesControls.add( glbImport, "importGLB" ).name( "import glb" );
	}

	/**
	 * Imports a glb chosen by the user at the root ( synced ).
	 * @param {"split"|"one mesh"} mode - one module per visible node, or the whole file in one MeshModule
	 */
	async #importGLB ( mode ) {
		const controller = new GLBImportController( this.#moduleRegistry );
		const file = await controller.pickFile( );
		if ( file === undefined ) {
			return;
		}

		if ( mode == "split" ) {
			await controller.importSplit( file );
		} else {
			await controller.importAsMesh( file );
		}
	}

	get gui ( ) {
		return this.#gui;
	}

	set modulesRegistry ( modulesRegistry ) {
		this.#moduleRegistry = modulesRegistry;

		this.#addModulesControlPanel( );

		this.#guiRegistry = new GUIRegistry( modulesRegistry, this.gui );
	}

	/**
	 * @param {( url: string, port: string ) => void} connectFn
	 * @param {( ) => void} disconnectFn
	 */
	setNetworkCallbacks ( connectFn, disconnectFn ) {
		this.#networkCallbacks.connect = connectFn;
		this.#networkCallbacks.disconnect = disconnectFn;
	}

	/** @param {Partial<InstanceActions>} actions */
	setInstanceCallbacks ( actions ) {
		this.#instanceActions = actions;
	}

	/**
	 * Updates the instance choices, keeping the selection when it still exists.
	 * @param {string[]} instancesList
	 */
	setInstancesList ( instancesList ) {
		const { selected } = this.#instance;
		this.#instance.selected = instancesList.includes( selected )
			? selected
			: this.#instance.joined != "none" && instancesList.includes( this.#instance.joined )
				? this.#instance.joined
				: instancesList[ 0 ] ?? "";

		/// options( ) replaces the controller at the end of the folder: put it back before join
		const controllers = this.#instance.controllers;
		controllers.selected = controllers.selected.options( instancesList ).name( "instance" );
		controllers.join.domElement.before( controllers.selected.domElement );
		controllers.selected.updateDisplay( );
	}

	/**
	 * @param {string|undefined} instanceUUID - joined instance, undefined when none
	 */
	setCurrentInstance ( instanceUUID ) {
		this.#instance.joined = instanceUUID ?? "none";
		this.#instance.controllers.joined.updateDisplay( );

		if ( instanceUUID !== undefined ) {
			this.#instance.selected = instanceUUID;
			this.#instance.controllers.selected.updateDisplay( );
		}
	}

	#handleConnection ( ) {
		this.#networkCallbacks?.connect( this.#connection.url, this.#connection.port );
	}

	#handleDisconnection (  ) {
		this.#networkCallbacks?.disconnect( );
	}
}
