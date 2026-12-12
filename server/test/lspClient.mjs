// A client for the built server, speaking JSON-RPC over stdio as VS Code does.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import * as rpc from 'vscode-jsonrpc/node.js';

const here = path.dirname( fileURLToPath( import.meta.url ) );
export const fixture = ( ...parts ) => path.join( here, 'fixtures', ...parts );
export const uri = file => pathToFileURL( file ).toString();

/** the position of the `nth` (from 0) whole-word `word` in `text` */
export function positionOf( text, word, nth = 0 ) {
	const re = new RegExp( `(?<![A-Za-z0-9_])${word.replace( /[.*+?^${}()|[\]\\]/g, '\\$&' )}(?![A-Za-z0-9_])`, 'g' );
	let m, i = 0;
	while( ( m = re.exec( text ) ) ) {
		if( i++ === nth ) {
			const before = text.slice( 0, m.index ).split( '\n' );
			return { line: before.length - 1, character: before[ before.length - 1 ].length };
		}
	}
	throw new Error( `no ${nth}th ${word}` );
}

export async function startServer() {
	// PEBBLE_LSP_SERVER: another build of the server (an older one, to see a test fail on it)
	const server = process.env.PEBBLE_LSP_SERVER ?? path.join( here, '..', 'out', 'server.js' );
	const proc = spawn( process.execPath, [ server, '--stdio' ], { stdio: [ 'pipe', 'pipe', 'inherit' ] } );
	const connection = rpc.createMessageConnection( new rpc.StreamMessageReader( proc.stdout ), new rpc.StreamMessageWriter( proc.stdin ) );
	/** uri -> every diagnostics notification, in order */
	const published = new Map();
	const waiting = [];
	connection.onNotification( 'textDocument/publishDiagnostics', p => {
		published.set( p.uri, [ ...( published.get( p.uri ) ?? [] ), p.diagnostics ] );
		for( const w of [ ...waiting ] ) if( w.check() ) waiting.splice( waiting.indexOf( w ), 1 );
	});
	connection.onNotification( 'window/logMessage', p => { if( p.type === 1 ) process.stderr.write( `[server] ${p.message}\n` ); } );
	connection.listen();
	const init = await connection.sendRequest( 'initialize', {
		processId: process.pid,
		rootUri: null,
		capabilities: { textDocument: { rename: { prepareSupport: true } } },
	});
	connection.sendNotification( 'initialized', {} );

	const versions = new Map();
	const client = {
		init,
		published,
		request: ( method, params ) => connection.sendRequest( method, params ),
		/** `at`: the URI the client names the file by (clients spell them their own way) */
		open( file, text = readFileSync( file, 'utf8' ), at = uri( file ) ) {
			versions.set( file, 1 );
			connection.sendNotification( 'textDocument/didOpen', { textDocument: { uri: at, languageId: 'pebble', version: 1, text } } );
			return text;
		},
		change( file, text ) {
			const version = ( versions.get( file ) ?? 1 ) + 1;
			versions.set( file, version );
			connection.sendNotification( 'textDocument/didChange', { textDocument: { uri: uri( file ), version }, contentChanges: [ { text } ] } );
		},
		close( file, at = uri( file ) ) {
			connection.sendNotification( 'textDocument/didClose', { textDocument: { uri: at } } );
		},
		/** the diagnostics last published under the URI `at` */
		publishedAt( at ) {
			const all = published.get( at );
			return all ? all[ all.length - 1 ] : undefined;
		},
		/** the last diagnostics published for `file` once `ok` holds for them (5 s at most) */
		diagnostics( file, ok = () => true ) {
			const last = () => { const all = published.get( uri( file ) ); return all ? all[ all.length - 1 ] : undefined; };
			return new Promise( ( resolve, reject ) => {
				const w = { check: () => { const d = last(); if( d && ok( d ) ) { resolve( d ); return true; } return false; } };
				if( w.check() ) return;
				waiting.push( w );
				setTimeout( () => reject( new Error( `no diagnostics for ${file} as expected: ${JSON.stringify( last() )}` ) ), 5000 );
			});
		},
		async stop() {
			await connection.sendRequest( 'shutdown' ).catch( () => {} );
			connection.sendNotification( 'exit' );
			connection.dispose();
			proc.kill();
		},
	};
	return client;
}
