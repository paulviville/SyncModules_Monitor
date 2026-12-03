/**
 * @typedef {Object} NetworkCallbacks
 * @property {( ) => void} [onOpen]
 * @property {( ) => void} [onError]
 * @property {( event: CloseEvent ) => void} [onClose]
 * @property {( message: string ) => void} [onMessage]
 */

/**
 * WebSocket connection to SyncModules_Server. Messages sent while not connected are dropped.
 */
export default class ClientNetwork {
	#socket;
	#callbacks;

	/**
	 * Opens a connection, closing the previous one.
	 * @param {string} [url]
	 * @param {string} [port]
	 */
	connect ( url = "ws://localhost", port = "3000" ) {
		console.log( `ClientNetwork - connect ( ${ url }:${ port } )` );

		this.#socket?.close( );

		const socket = new WebSocket( `${ url }:${ port }` );
		this.#socket = socket;

		/// events of a replaced socket are ignored
		socket.onopen = ( ) => { if ( socket === this.#socket ) this.#handleOnOpen( ); };
		socket.onmessage = ( event ) => { if ( socket === this.#socket ) this.#handleOnMessage( event.data ); };
		socket.onerror = ( error ) => { if ( socket === this.#socket ) this.#handleOnError( error ); };
		socket.onclose = ( event ) => { if ( socket === this.#socket ) this.#handleOnClose( event ); };
	}

	disconnect ( ) {
		this.#socket?.close( );
	}

	/** @returns {boolean} */
	get connected ( ) {
		return this.#socket?.readyState === WebSocket.OPEN;
	}

	#handleOnOpen ( ) {
		console.log( `ClientNetwork - connected` );

		this.#callbacks?.onOpen?.( );
	}

	#handleOnError ( error ) {
		console.error( 'ClientNetwork - WebSocket error:', error );

		this.#callbacks?.onError?.( );
	}

	#handleOnClose ( event ) {
		if ( event.wasClean ) {
			console.log( `ClientNetwork - closed, code=${ event.code }, reason=${ event.reason }` );
		} else {
			console.warn( 'ClientNetwork - connection closed unexpectedly.' );
		}

		this.#socket = undefined;
		this.#callbacks?.onClose?.( event );
	}

	#handleOnMessage ( message ) {
		this.#callbacks?.onMessage?.( message );
	}

	/** @param {NetworkCallbacks} callbacks */
	setCallbacks ( callbacks ) {
		this.#callbacks = callbacks;
	}

	/** @param {string} message */
	#send ( message ) {
		if ( !this.connected ) {
			return;
		}

		this.#socket.send( message );
	}

	/** @returns {( message: string ) => void} */
	get send ( ) {
		return this.#send.bind( this );
	}
}
