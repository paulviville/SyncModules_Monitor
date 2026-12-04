import GUI from './three/libs/lil-gui.module.min.js';

import GUIRegistry from './SyncModulesTUI/index.js';
import { ModuleTypes, uuid } from './SyncModules/index.js';
import GLBImportController from './SyncModulesViews/Controllers/GLBImportController.js';
import CameraModule from './SyncModules/CameraModule.js';
import { MONITOR_MODES } from './MonitorController.js';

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
 * Sidebar: connection, instances, monitoring, module creation and one folder per module ( GUIRegistry,
 * collapsed ). CameraModules belong to other users: their folders are read only.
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

	#monitoring = {
		folder: undefined,
		controllers: {

		},
		monitor: undefined,
		mode: MONITOR_MODES.overview,
		camera: "",
		cameras: 0,
	}

	#record = {
		folder: undefined,
		controllers: {

		},
		logger: undefined,
		replayer: undefined,
	}

	constructor ( ) {
		this.#addConnectionPanel( );
		this.#addInstancePanel( );
	}

	/**
	 * Record ( ModulesLogger ) and replay ( ModulesReplayer, synced to the instance ) of the modules.
	 * No recording while a replay plays, no replay while recording.
	 * @param {import( "./ModulesLogger.js" ).default} logger
	 * @param {import( "./ModulesReplayer.js" ).default} replayer
	 */
	addRecordPanel ( logger, replayer ) {
		const folder = this.#gui.addFolder( "Record / Replay" );
		this.#record.folder = folder;
		this.#record.logger = logger;
		this.#record.replayer = replayer;

		const seconds = ( ms ) => ( ms / 1000 ).toFixed( 1 );
		const display = {
			get recorded ( ) {
				return logger.recording || logger.hasLog
					? `${ logger.recording ? "● " : "" }${ logger.eventsCount } events, ${ seconds( logger.time ) } s`
					: "none";
			},
			get replay ( ) {
				return replayer.hasLog
					? `${ replayer.eventIndex } / ${ replayer.eventsCount } events, ${ seconds( replayer.clock ) } / ${ seconds( replayer.duration ) } s`
					: "none";
			},
		};

		const actions = {
			record: ( ) => logger.record( ),
			stop: ( ) => logger.stop( ),
			save: ( ) => logger.save( ),
			clearRecord: ( ) => logger.clear( ),
			replayRecord: ( ) => { if ( logger.hasLog ) replayer.load( logger.log ) },
			load: ( ) => replayer.loadFile( ),
			play: ( ) => replayer.play( ),
			pause: ( ) => replayer.pause( ),
			restart: ( ) => replayer.restart( ),
			clearReplay: ( ) => replayer.clear( ),
		};
		const settings = {
			get speed ( ) { return replayer.speed },
			set speed ( speed ) { replayer.speed = speed },
			get loop ( ) { return replayer.loop },
			set loop ( loop ) { replayer.loop = loop },
		};

		const controllers = this.#record.controllers;
		controllers.recorded = folder.add( display, "recorded" ).disable( ).listen( );
		controllers.record = folder.add( actions, "record" );
		controllers.stop = folder.add( actions, "stop" );
		controllers.save = folder.add( actions, "save" ).name( "save json" );
		controllers.clearRecord = folder.add( actions, "clearRecord" ).name( "clear recording" );

		controllers.replay = folder.add( display, "replay" ).disable( ).listen( );
		controllers.replayRecord = folder.add( actions, "replayRecord" ).name( "load recording" );
		controllers.load = folder.add( actions, "load" ).name( "load json" );
		controllers.play = folder.add( actions, "play" );
		controllers.pause = folder.add( actions, "pause" );
		controllers.restart = folder.add( actions, "restart" );
		controllers.speed = folder.add( settings, "speed", 0.1, 10, 0.1 );
		controllers.loop = folder.add( settings, "loop" );
		controllers.clearReplay = folder.add( actions, "clearReplay" ).name( "clear replay" );

		logger.setCallbacks( { onStateChange: ( ) => this.#updateRecordState( ) } );
		replayer.setCallbacks( { onStateChange: ( ) => this.#updateRecordState( ) } );
		this.#updateRecordState( );
	}

	/**
	 * Enables the record / replay actions available in the current state.
	 */
	#updateRecordState ( ) {
		const { logger, replayer, controllers } = this.#record;
		const recording = logger.recording;
		const playing = replayer.playing;

		controllers.record.enable( !recording && !playing );
		controllers.stop.enable( recording );
		controllers.save.enable( logger.hasLog );
		controllers.clearRecord.enable( recording || logger.hasLog );

		controllers.replayRecord.enable( logger.hasLog && !playing );
		controllers.load.enable( !playing );
		controllers.play.enable( replayer.hasLog && !playing && !recording );
		controllers.pause.enable( playing );
		controllers.restart.enable( replayer.hasLog && !recording );
		controllers.clearReplay.enable( replayer.hasLog );
	}

	/**
	 * Mode, followed camera and number of cameras of a MonitorController.
	 * @param {import( "./MonitorController.js" ).default} monitor
	 */
	addMonitoringPanel ( monitor ) {
		const folder = this.#gui.addFolder( "Monitoring" );
		this.#monitoring.folder = folder;
		this.#monitoring.monitor = monitor;

		const controllers = this.#monitoring.controllers;
		controllers.mode = folder.add( this.#monitoring, "mode", Object.values( MONITOR_MODES ) )
			.onChange( ( mode ) => { monitor.mode = mode } );
		controllers.camera = folder.add( this.#monitoring, "camera", { } );
		controllers.cameras = folder.add( this.#monitoring, "cameras" ).disable( );

		monitor.setCallbacks( {
			onCamerasChange: ( ) => this.#updateMonitoringCameras( ),
			onStateChange: ( ) => this.#updateMonitoringState( ),
		} );
		this.#updateMonitoringCameras( );
		this.#updateMonitoringState( );
	}

	/**
	 * Rebuilds the camera choices: "label ( short UUID )" -> UUID, labels are not unique.
	 */
	#updateMonitoringCameras ( ) {
		const { monitor, controllers } = this.#monitoring;
		const cameras = monitor.cameras;

		const options = { "none": "" };
		for ( const module of cameras ) {
			options[ `${ module.label } ( ${ module.UUID.slice( 0, 8 ) } )` ] = module.UUID;
		}

		this.#monitoring.camera = monitor.followedUUID ?? "";
		/// options( ) replaces the controller at the end of the folder, without its onChange
		controllers.camera = controllers.camera.options( options ).name( "camera" )
			.onChange( ( UUID ) => monitor.follow( UUID || undefined ) );
		controllers.cameras.domElement.before( controllers.camera.domElement );
		controllers.camera.updateDisplay( );

		this.#monitoring.cameras = cameras.length;
		controllers.cameras.updateDisplay( );
	}

	#updateMonitoringState ( ) {
		const { monitor, controllers } = this.#monitoring;
		this.#monitoring.mode = monitor.mode;
		this.#monitoring.camera = monitor.followedUUID ?? "";
		controllers.mode.updateDisplay( );
		controllers.camera.updateDisplay( );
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
		this.#guiRegistry.folder.close( );

		/// registered after the GUIRegistry one: the module GUI exists when called
		for ( const UUID of modulesRegistry.modules.keys( ) ) {
			this.#lockCameraGUI( { UUID } );
		}
		modulesRegistry.setOnChange( modulesRegistry.commands.addModule,
			( moduleData ) => this.#lockCameraGUI( moduleData )
		);
	}

	/**
	 * Disables every controller of a CameraModule GUI ( delete included ): cameras of other users are not
	 * controlled from here.
	 * @param {{ UUID: string }} moduleData
	 */
	#lockCameraGUI ( { UUID } ) {
		if ( !( this.#moduleRegistry.getModule( UUID ) instanceof CameraModule ) ) {
			return;
		}

		this.#guiRegistry.getGUI( UUID )?.folder.controllersRecursive( )
			.forEach( controller => controller.disable( ) );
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
