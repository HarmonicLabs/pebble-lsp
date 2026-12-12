import { PebbleDebugSession } from './debugSession.js';

/*
 * The Pebble debug adapter: the Debug Adapter Protocol over stdin/stdout (`node debugAdapter.js`).
 * VS Code starts it for `pebble` debug configurations; any other DAP client can too.
 */

const session = new PebbleDebugSession( msg => {
	const json = JSON.stringify( msg );
	process.stdout.write( `Content-Length: ${Buffer.byteLength( json, 'utf8' )}\r\n\r\n${json}` );
});

let buffer = Buffer.alloc( 0 );
process.stdin.on( 'data', ( chunk: Buffer ) => {
	buffer = Buffer.concat([ buffer, chunk ]);
	while( true ) {
		const headerEnd = buffer.indexOf( '\r\n\r\n' );
		if( headerEnd < 0 ) return;
		const header = buffer.subarray( 0, headerEnd ).toString( 'ascii' );
		const match = /Content-Length:\s*(\d+)/i.exec( header );
		if( match === null ) {
			// not a message: skip the header
			buffer = buffer.subarray( headerEnd + 4 );
			continue;
		}
		const length = Number( match[1] );
		if( buffer.length < headerEnd + 4 + length ) return;
		const body = buffer.subarray( headerEnd + 4, headerEnd + 4 + length ).toString( 'utf8' );
		buffer = buffer.subarray( headerEnd + 4 + length );
		try { session.handle( JSON.parse( body ) ); }
		catch( e ) { process.stderr.write( 'pebble debug adapter: ' + String( e ) + '\n' ); }
	}
});
process.stdin.on( 'end', () => process.exit( 0 ) );
