import { PerspectiveCamera, Vector2, Vector3 } from './three/three.module.js';
import CameraModule from './SyncModules/legacy/CameraModule.js';

/**
 * View modes of the monitor.
 * @enum {string}
 */
export const MONITOR_MODES = Object.freeze( {
	overview: "Overview", /// own camera, orbit controls
	follow: "Follow", /// renders from one CameraModule
	grid: "Grid", /// renders from every CameraModule, or a subset
} );

/**
 * @typedef {Object} MonitorCallbacks
 * @property {( ) => void} [onCamerasChange] - a CameraModule was added, removed or relabeled
 * @property {( ) => void} [onStateChange] - mode, followed camera or grid selection changed
 */

/**
 * @typedef {Object} Tile
 * @property {CameraModule} module
 * @property {number} x - css px, from the left
 * @property {number} y - css px, from the top
 * @property {number} width - css px
 * @property {number} height - css px
 */

/**
 * Keeps the list of the CameraModules of a ModulesRegistry and renders the scene from them.
 *
 * The client camera ( SceneController ) is not a CameraModule: it is never sent.
 * Rendered cameras take the transform of their module ( world transform of its view ) and the fov,
 * near and far of the client camera, their aspect fits the area they are rendered in.
 * The frustum helper of a camera is hidden while rendering from it.
 */
export default class MonitorController {
	static gridGap = 2; /// css px between grid tiles
	static clearColor = 0x111111; /// around grid tiles

	#sceneController;
	#modulesRegistry;
	#viewsRegistry;

	#cameras = new Map( ); /// module UUID -> { module, unsubscribe }
	#mode = MONITOR_MODES.overview;
	#followedUUID;
	#gridSubset; /// Set of module UUIDs shown in the grid, undefined: all cameras
	#callbacks = { };

	#renderCamera = new PerspectiveCamera( );
	#size = new Vector2( );
	#scale = new Vector3( );

	#overlay = document.createElement( "div" );
	#message = document.createElement( "div" );
	#labels = [ ]; /// div per tile

	/**
	 * @param {Object} params
	 * @param {import( "./SceneController.js" ).default} params.sceneController
	 * @param {import( "./SyncModules/Core/ModulesRegistry.js" ).default} params.modulesRegistry
	 * @param {import( "./SyncModulesViews/ViewsRegistry.js" ).default} params.viewsRegistry
	 * @param {HTMLElement} params.container - element of the canvas, holds the labels overlay
	 */
	constructor ( { sceneController, modulesRegistry, viewsRegistry, container } ) {
		this.#sceneController = sceneController;
		this.#modulesRegistry = modulesRegistry;
		this.#viewsRegistry = viewsRegistry;

		this.#overlay.id = "monitor-overlay";
		this.#message.className = "monitor-message";
		this.#overlay.appendChild( this.#message );
		container.appendChild( this.#overlay );

		for ( const UUID of modulesRegistry.modules.keys( ) ) {
			this.#addCamera( { UUID } );
		}
		modulesRegistry.setOnChange( modulesRegistry.commands.addModule,
			( moduleData ) => this.#addCamera( moduleData )
		);
		modulesRegistry.setOnChange( modulesRegistry.commands.removeModule,
			( moduleData ) => this.#removeCamera( moduleData )
		);

		sceneController.renderView = ( renderer, scene, camera ) => this.#render( renderer, scene, camera );
	}

	/** @param {MonitorCallbacks} callbacks */
	setCallbacks ( callbacks ) {
		this.#callbacks = callbacks;
	}

	/** @returns {CameraModule[]} in arrival order */
	get cameras ( ) {
		return [ ...this.#cameras.values( ) ].map( ( { module } ) => module );
	}

	/** @returns {string} one of MONITOR_MODES */
	get mode ( ) {
		return this.#mode;
	}

	/** @param {string} mode - one of MONITOR_MODES */
	set mode ( mode ) {
		if ( !Object.values( MONITOR_MODES ).includes( mode ) || mode == this.#mode ) {
			return;
		}

		this.#setMode( mode );
		this.#callbacks.onStateChange?.( );
	}

	/** @param {string} mode - one of MONITOR_MODES */
	#setMode ( mode ) {
		this.#mode = mode;
		/// orbit controls only move the overview camera
		this.#sceneController.controls.enabled = mode == MONITOR_MODES.overview;
	}

	/** @returns {string|undefined} UUID of the followed CameraModule */
	get followedUUID ( ) {
		return this.#followedUUID;
	}

	/**
	 * Follows a CameraModule, switching to Follow mode.
	 * @param {string|undefined} UUID - undefined follows none
	 */
	follow ( UUID ) {
		this.#followedUUID = this.#cameras.has( UUID ) ? UUID : undefined;
		this.#setMode( MONITOR_MODES.follow );
		this.#callbacks.onStateChange?.( );
	}

	/**
	 * Follows the next ( or previous ) CameraModule of the list, looping.
	 * @param {number} [step] - 1 next, -1 previous
	 */
	followNext ( step = 1 ) {
		const UUIDs = [ ...this.#cameras.keys( ) ];
		if ( UUIDs.length == 0 ) {
			this.follow( undefined );
			return;
		}

		const index = UUIDs.indexOf( this.#followedUUID );
		const next = index == -1
			? ( step > 0 ? 0 : UUIDs.length - 1 )
			: ( ( index + step ) % UUIDs.length + UUIDs.length ) % UUIDs.length;
		this.follow( UUIDs[ next ] );
	}

	/** @returns {boolean} true if the grid shows every camera, false if only a subset */
	get gridAll ( ) {
		return this.#gridSubset === undefined;
	}

	/**
	 * Grid of every camera, or of a subset. The subset starts with the current cameras,
	 * cameras added later are not in it.
	 * @param {boolean} all
	 */
	set gridAll ( all ) {
		if ( all == this.gridAll ) {
			return;
		}

		this.#gridSubset = all ? undefined : new Set( this.#cameras.keys( ) );
		this.#callbacks.onStateChange?.( );
	}

	/**
	 * @param {string} UUID
	 * @returns {boolean} true if the camera is shown in the grid
	 */
	isInGrid ( UUID ) {
		return this.#cameras.has( UUID ) && ( this.#gridSubset?.has( UUID ) ?? true );
	}

	/**
	 * Adds or removes a camera from the grid subset, no effect when the grid shows every camera.
	 * @param {string} UUID
	 * @param {boolean} inGrid
	 */
	setInGrid ( UUID, inGrid ) {
		if ( this.#gridSubset === undefined || !this.#cameras.has( UUID ) || inGrid == this.#gridSubset.has( UUID ) ) {
			return;
		}

		inGrid ? this.#gridSubset.add( UUID ) : this.#gridSubset.delete( UUID );
		this.#callbacks.onStateChange?.( );
	}

	/**
	 * Grid as square as possible: rows = round( sqrt( count ) ), columns = ceil( count / rows ),
	 * swapped when the area is taller than wide.
	 * @param {number} count - at least 1
	 * @param {number} width
	 * @param {number} height
	 * @returns {{ rows: number, columns: number }}
	 */
	static gridLayout ( count, width, height ) {
		const m = Math.max( 1, Math.round( Math.sqrt( count ) ) );
		const n = Math.ceil( count / m );
		return width >= height ? { rows: m, columns: n } : { rows: n, columns: m };
	}

	/** @param {{ UUID: string }} moduleData */
	#addCamera ( { UUID } ) {
		const module = this.#modulesRegistry.getModule( UUID );
		if ( !( module instanceof CameraModule ) || this.#cameras.has( UUID ) ) {
			return;
		}

		const unsubscribe = module.setOnChange( module.commands.setLabel,
			( ) => this.#callbacks.onCamerasChange?.( )
		);
		this.#cameras.set( UUID, { module, unsubscribe } );
		this.#callbacks.onCamerasChange?.( );
	}

	/** @param {{ UUID: string }} moduleData */
	#removeCamera ( { UUID } ) {
		const camera = this.#cameras.get( UUID );
		if ( camera === undefined ) {
			return;
		}

		camera.unsubscribe( );
		this.#cameras.delete( UUID );
		this.#gridSubset?.delete( UUID );
		this.#callbacks.onCamerasChange?.( );

		if ( UUID == this.#followedUUID ) {
			this.#followedUUID = undefined;
			this.#callbacks.onStateChange?.( );
		}
	}

	/**
	 * Render loop of the SceneController.
	 * @param {import( "./three/three.module.js" ).WebGLRenderer} renderer
	 * @param {import( "./three/three.module.js" ).Scene} scene
	 * @param {import( "./three/three.module.js" ).PerspectiveCamera} camera - client camera
	 */
	#render ( renderer, scene, camera ) {
		const { x: width, y: height } = renderer.getSize( this.#size );

		/// the scene background is left as clear color by the previous render
		renderer.setClearColor( MonitorController.clearColor );
		renderer.setScissorTest( false );
		renderer.setViewport( 0, 0, width, height );
		renderer.clear( );

		let tiles = [ ];
		let message = "";
		switch ( this.#mode ) {
			case MONITOR_MODES.follow: {
				const module = this.#cameras.get( this.#followedUUID )?.module;
				if ( module === undefined ) {
					message = "No camera followed";
					break;
				}
				tiles = [ { module, x: 0, y: 0, width, height } ];
				break;
			}
			case MONITOR_MODES.grid:
				tiles = this.#gridTiles( width, height );
				if ( tiles.length == 0 ) {
					message = this.#cameras.size == 0 ? "No cameras" : "No camera selected";
				}
				break;
		}

		if ( tiles.length == 0 && this.#mode != MONITOR_MODES.grid ) {
			renderer.render( scene, camera );
		}

		renderer.setScissorTest( true );
		for ( const tile of tiles ) {
			this.#renderTile( renderer, scene, camera, tile, height );
		}
		renderer.setScissorTest( false );
		renderer.setViewport( 0, 0, width, height );

		this.#updateOverlay( tiles, message );
	}

	/**
	 * @param {number} width
	 * @param {number} height
	 * @returns {Tile[]}
	 */
	#gridTiles ( width, height ) {
		const modules = this.cameras.filter( module => this.isInGrid( module.UUID ) );
		if ( modules.length == 0 ) {
			return [ ];
		}

		const { rows, columns } = MonitorController.gridLayout( modules.length, width, height );
		const tileWidth = width / columns;
		const tileHeight = height / rows;
		const gap = MonitorController.gridGap / 2;

		return modules.map( ( module, i ) => {
			const row = Math.floor( i / columns );
			const column = i % columns;
			return {
				module,
				x: Math.round( column * tileWidth + gap ),
				y: Math.round( row * tileHeight + gap ),
				width: Math.round( tileWidth - 2 * gap ),
				height: Math.round( tileHeight - 2 * gap ),
			};
		} );
	}

	/**
	 * Renders the scene from a CameraModule in a tile, its frustum helper hidden.
	 * @param {import( "./three/three.module.js" ).WebGLRenderer} renderer
	 * @param {import( "./three/three.module.js" ).Scene} scene
	 * @param {import( "./three/three.module.js" ).PerspectiveCamera} camera - fov, near and far source
	 * @param {Tile} tile
	 * @param {number} height - css px, of the canvas
	 */
	#renderTile ( renderer, scene, camera, tile, height ) {
		const renderCamera = this.#renderCamera;
		renderCamera.fov = camera.fov;
		renderCamera.near = camera.near;
		renderCamera.far = camera.far;
		renderCamera.aspect = tile.width / Math.max( 1, tile.height );
		renderCamera.updateProjectionMatrix( );

		const view = this.#viewsRegistry.getView( tile.module.UUID );
		if ( view ) {
			view.updateWorldMatrix( true, false );
			view.matrixWorld.decompose( renderCamera.position, renderCamera.quaternion, this.#scale );
		} else {
			const { translation, rotation } = tile.module.transform;
			renderCamera.position.fromArray( translation );
			renderCamera.quaternion.fromArray( rotation );
		}
		renderCamera.updateMatrixWorld( );

		const helpers = view?.children.filter( child => child.type == "CameraHelper" && child.visible ) ?? [ ];
		helpers.forEach( helper => helper.visible = false );

		/// webgl viewports start at the bottom
		const y = height - tile.y - tile.height;
		renderer.setViewport( tile.x, y, tile.width, tile.height );
		renderer.setScissor( tile.x, y, tile.width, tile.height );
		renderer.clear( );
		renderer.render( scene, renderCamera );

		helpers.forEach( helper => helper.visible = true );
	}

	/**
	 * One label per tile ( top left corner ), and a centered message.
	 * @param {Tile[]} tiles
	 * @param {string} message - hidden if empty
	 */
	#updateOverlay ( tiles, message ) {
		while ( this.#labels.length < tiles.length ) {
			const label = document.createElement( "div" );
			label.className = "monitor-label";
			this.#overlay.appendChild( label );
			this.#labels.push( label );
		}
		while ( this.#labels.length > tiles.length ) {
			this.#labels.pop( ).remove( );
		}

		tiles.forEach( ( tile, i ) => {
			const label = this.#labels[ i ];
			const left = `${ tile.x }px`;
			const top = `${ tile.y }px`;
			const maxWidth = `${ tile.width }px`;
			if ( label.style.left != left ) label.style.left = left;
			if ( label.style.top != top ) label.style.top = top;
			if ( label.style.maxWidth != maxWidth ) label.style.maxWidth = maxWidth;
			if ( label.textContent != tile.module.label ) label.textContent = tile.module.label;
		} );

		if ( this.#message.textContent != message ) {
			this.#message.textContent = message;
		}
		this.#message.hidden = message == "";
	}
}
