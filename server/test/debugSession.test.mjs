// node --test: the debug adapter steps through a recorded test, forwards and backwards
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PebbleDebugSession } from '../out/debugSession.js';

const FIXTURE = path.join( path.dirname( fileURLToPath( import.meta.url ) ), 'fixtures', 'debug' );
const FILE = path.join( FIXTURE, 'src', 'index.test.pebble' );

/** a session driven like a client: `request` resolves with the response, `events` collects the rest */
function client() {
	const events = [];
	const waiting = new Map();
	const eventWaiters = [];
	let seq = 1;
	const session = new PebbleDebugSession( msg => {
		if( msg.type === 'response' ) { waiting.get( msg.request_seq )?.( msg ); waiting.delete( msg.request_seq ); }
		else {
			events.push( msg );
			for( const w of eventWaiters.splice( 0 ) ) w();
		}
	});
	const request = ( command, args ) => new Promise( resolve => {
		const s = seq++;
		waiting.set( s, resolve );
		session.handle({ seq: s, type: 'request', command, arguments: args });
	});
	const nextStop = async () => {
		while( true ) {
			const at = events.findIndex( e => e.event === 'stopped' || e.event === 'terminated' );
			if( at >= 0 ) return events.splice( at, 1 )[0];
			await new Promise( r => eventWaiters.push( r ) );
		}
	};
	return { request, nextStop, events };
}

async function launch( c, args ) {
	await c.request( 'initialize', { linesStartAt1: true, columnsStartAt1: true } );
	const launched = c.request( 'launch', { file: FILE, test: 'sums', ...args } );
	await c.request( 'configurationDone' );
	const res = await launched;
	assert.equal( res.success, true, res.message );
	return c.nextStop();
}

async function top( c ) {
	const { body } = await c.request( 'stackTrace', { threadId: 1 } );
	return body.stackFrames[0];
}

async function locals( c, frameId = 0 ) {
	const { body } = await c.request( 'scopes', { frameId } );
	const out = {};
	for( const scope of body.scopes ) {
		if( scope.name === 'Declared here' ) continue;
		const vars = await c.request( 'variables', { variablesReference: scope.variablesReference } );
		for( const v of vars.body.variables ) out[ v.name ] = v.value;
	}
	return out;
}

test( 'stops at entry, steps forward into calls and back one statement at a time', async () => {
	const c = client();
	const entry = await launch( c );
	assert.equal( entry.body.reason, 'entry' );
	assert.equal( ( await top( c ) ).line, 30 );          // const s = sumTo( 4 )

	await c.request( 'stepIn', { threadId: 1 } );
	assert.equal( ( await c.nextStop() ).body.reason, 'step' );
	const inSumTo = await top( c );
	assert.equal( inSumTo.name, 'sumTo' );
	assert.equal( inSumTo.line, 2 );                       // let acc = 0
	assert.deepEqual( await locals( c ), { n: '4' } );

	await c.request( 'stepBack', { threadId: 1 } );
	await c.nextStop();
	assert.equal( ( await top( c ) ).line, 30 );

	// over the call: the next statement of the test
	await c.request( 'next', { threadId: 1 } );
	await c.nextStop();
	assert.equal( ( await top( c ) ).line, 31 );
	assert.deepEqual( await locals( c ), { s: '10' } );
});

test( 'breakpoints: continue and reverse continue; the failure stops as an exception', async () => {
	const c = client();
	await c.request( 'initialize', {} );
	const launched = c.request( 'launch', { file: FILE, test: 'sums', stopOnEntry: false } );
	const bp = await c.request( 'setBreakpoints', { source: { path: FILE }, breakpoints: [{ line: 4 }, { line: 19 }] } );
	assert.equal( bp.success, true );
	await c.request( 'configurationDone' );
	await launched;

	// line 4 is `acc = acc + i`, in each iteration of the loop
	assert.equal( ( await c.nextStop() ).body.reason, 'breakpoint' );
	let frame = await top( c );
	assert.equal( frame.line, 4 );
	assert.match( frame.name, /iteration 1/ );
	assert.deepEqual( await locals( c ), { n: '4', acc: '0', i: '1' } );

	await c.request( 'continue', { threadId: 1 } );
	await c.nextStop();
	frame = await top( c );
	assert.match( frame.name, /iteration 2/ );
	assert.deepEqual( await locals( c ), { n: '4', acc: '1', i: '2' } );

	await c.request( 'reverseContinue', { threadId: 1 } );
	await c.nextStop();
	assert.match( ( await top( c ) ).name, /iteration 1/ );

	// iterations 2 to 4, then `return y;` in classify (line 19), then the failing assert
	const reasons = [];
	for( let i = 0; i < 5; i++ ) {
		await c.request( 'continue', { threadId: 1 } );
		reasons.push( ( await c.nextStop() ).body.reason );
	}
	assert.deepEqual( reasons, [ 'breakpoint', 'breakpoint', 'breakpoint', 'breakpoint', 'exception' ] );
	const failed = await top( c );
	assert.equal( failed.line, 37 );
	const info = await c.request( 'exceptionInfo', { threadId: 1 } );
	assert.equal( info.success, true );
	const ev = await c.request( 'evaluate', { expression: 'big', frameId: 0 } );
	assert.equal( ev.body.result, '2' );
});

test( 'a launch that cannot run says why and terminates', async () => {
	const c = client();
	await c.request( 'initialize', {} );
	const res = await c.request( 'launch', { file: FILE, test: 'no_such_test' } );
	assert.equal( res.success, false );
	assert.match( res.message, /no test named/ );
	assert.equal( ( await c.nextStop() ).event, 'terminated' );
});
