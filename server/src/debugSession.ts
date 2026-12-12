import {
	Compiler,
	decodeValue,
	formatValue,
	parseSavedEvaluation,
	savedEvaluationTerm,
	typeName,
	valueChildren,
} from '@harmoniclabs/pebble';
import type { DebugFrame, DebugRun, DebugStmt, DebugVariable, RecordEvaluationOptions, ValueNode } from '@harmoniclabs/pebble';
import type { DebugProtocol } from '@vscode/debugprotocol';
import * as path from 'path';
import * as fs from 'fs';
import { createFsCompilerIoApi, projectCompilerOptions, projectRootOf } from './project.js';

/*
 * A Debug Adapter Protocol session over a recorded Pebble evaluation (see `DebugRun`): the
 * whole run is recorded before the first stop, so every step can be reached in both
 * directions; `stepBack` goes back one statement, `reverseContinue` to the previous
 * breakpoint. The steps are the statements in source order, as `pebble debug` prints them.
 */

/** the `launch` arguments of a `pebble` debug configuration */
export interface PebbleLaunchArgs {
	/** the test to debug (its name, or part of it) */
	test?: string;
	/** the file the test is in; for `evaluation`, any file of the project (default: `cwd`'s config) */
	file?: string;
	/** a saved script evaluation (buildooor `saveFailedEvaluations`) to replay against the project */
	evaluation?: string;
	/** stop at the first step (default `true`); otherwise run to the first breakpoint or the failure */
	stopOnEntry?: boolean;
	/** directory relative paths are resolved from */
	cwd?: string;
	maxStates?: number;
}

type Message = DebugProtocol.ProtocolMessage & Partial<DebugProtocol.Request>;

interface Loaded {
	run: DebugRun;
	title: string;
}

const SHORT = { maxDepth: 2, maxItems: 8, maxBytes: 32 };

export class PebbleDebugSession
{
	private seq = 1;
	private run: DebugRun | undefined = undefined;
	private current = 0;
	private stopOnEntry = true;
	private launched = false;
	private configured = false;
	private started = false;
	private readonly breakpoints = new Map<string, Set<number>>();
	private readonly refs = new Map<number, () => DebugProtocol.Variable[]>();
	private nextRef = 1;

	constructor(
		private readonly send: ( msg: object ) => void,
		/** compiles and records the run a launch asks for */
		private readonly load: ( args: PebbleLaunchArgs ) => Promise<Loaded> = loadRun
	) {}

	handle( msg: Message ): void
	{
		if( msg.type !== 'request' ) return;
		const respond = ( body?: unknown ) => this.respond( msg, body );
		const fail = ( message: string ) => this.respond( msg, undefined, message );
		try {
			switch( msg.command ) {
				case 'initialize':
					respond({
						supportsConfigurationDoneRequest: true,
						supportsStepBack: true,
						supportsEvaluateForHovers: true,
						supportsExceptionInfoRequest: true,
						supportsTerminateRequest: true,
						supportsRestartRequest: false,
						supportsStepInTargetsRequest: false,
					});
					this.event( 'initialized' );
					return;
				case 'launch':
					this.stopOnEntry = msg.arguments?.stopOnEntry !== false;
					this.load( msg.arguments ?? {} ).then(
						({ run, title }) => {
							this.run = run;
							this.launched = true;
							respond();
							this.output( title + '\n' + this.summary() + '\n' );
							for( const log of run.recording.logs ) this.output( 'trace: ' + log + '\n', 'stdout' );
							this.maybeStart();
						},
						err => {
							fail( err instanceof Error ? err.message : String( err ) );
							this.event( 'terminated' );
						}
					);
					return;
				case 'setBreakpoints': {
					const file = msg.arguments?.source?.path as string | undefined;
					const lines: number[] = ( msg.arguments?.breakpoints ?? [] ).map( ( b: DebugProtocol.SourceBreakpoint ) => b.line );
					if( file !== undefined ) this.breakpoints.set( normalize( file ), new Set( lines ) );
					respond({ breakpoints: lines.map( line => ({ verified: this.hasStepAt( file, line ), line }) ) });
					return;
				}
				case 'setExceptionBreakpoints':
					respond({});
					return;
				case 'configurationDone':
					this.configured = true;
					respond();
					this.maybeStart();
					return;
				case 'threads':
					respond({ threads: [{ id: 1, name: 'evaluation' }] });
					return;
				case 'stackTrace':
					respond( this.stackTrace() );
					return;
				case 'scopes':
					respond({ scopes: this.scopes( msg.arguments?.frameId ?? 0 ) });
					return;
				case 'variables':
					respond({ variables: this.refs.get( msg.arguments?.variablesReference )?.() ?? [] });
					return;
				case 'evaluate':
					respond( this.evaluate( String( msg.arguments?.expression ?? '' ), msg.arguments?.frameId ?? 0 ) );
					return;
				case 'exceptionInfo': {
					const error = this.errorMessage();
					respond({ exceptionId: 'evaluation failed', description: error, breakMode: 'always' });
					return;
				}
				case 'next':
					respond();
					this.moveTo( this.requireRun().next( this.current, 'over' ) );
					return;
				case 'stepIn':
					respond();
					this.moveTo( this.requireRun().next( this.current, 'into' ) );
					return;
				case 'stepOut':
					respond();
					this.moveTo( this.requireRun().next( this.current, 'out' ) );
					return;
				case 'stepBack':
					respond();
					this.moveTo( this.requireRun().prev( this.current, 'into' ), true );
					return;
				case 'continue':
					respond({ allThreadsContinued: true });
					this.continueForward();
					return;
				case 'reverseContinue':
					respond();
					this.continueBackward();
					return;
				case 'pause':
					respond();
					this.stopped( 'pause' );
					return;
				case 'disconnect':
				case 'terminate':
					respond();
					this.event( 'terminated' );
					return;
				default:
					fail( `unsupported request '${msg.command}'` );
			}
		}
		catch( e ) {
			fail( e instanceof Error ? e.message : String( e ) );
		}
	}

	private maybeStart(): void
	{
		if( !this.launched || !this.configured || this.started ) return;
		this.started = true;
		const run = this.requireRun();
		if( run.steps.length === 0 ) {
			this.output( 'the evaluation ran no statement of this project\n' );
			this.event( 'terminated' );
			return;
		}
		this.current = 0;
		if( this.stopOnEntry || this.isBreakpoint( 0 ) ) this.stopped( this.isBreakpoint( 0 ) ? 'breakpoint' : 'entry' );
		else this.continueForward();
	}

	private requireRun(): DebugRun
	{
		if( this.run === undefined ) throw new Error( 'not launched' );
		return this.run;
	}

	/** stops at `index`; past the last step, stays at the last one */
	private moveTo( index: number, backwards = false ): void
	{
		const run = this.requireRun();
		if( index < 0 ) {
			this.output( backwards ? 'this is the first step of the evaluation\n' : 'this is the last step of the evaluation\n' );
			this.stopped( 'step' );
			return;
		}
		this.current = index;
		this.stopped( run.steps[ index ].failed ? 'exception' : 'step' );
	}

	private continueForward(): void
	{
		const run = this.requireRun();
		for( let i = this.current + 1; i < run.steps.length; i++ ) {
			if( this.isBreakpoint( i ) ) { this.current = i; this.stopped( 'breakpoint' ); return; }
			if( run.steps[i].failed ) { this.current = i; this.stopped( 'exception' ); return; }
		}
		this.current = run.steps.length - 1;
		this.output( 'end of the evaluation: ' + this.summary() + '\n' );
		this.stopped( 'step' );
	}

	private continueBackward(): void
	{
		for( let i = this.current - 1; i >= 0; i-- ) {
			if( this.isBreakpoint( i ) ) { this.current = i; this.stopped( 'breakpoint' ); return; }
		}
		this.current = 0;
		this.stopped( 'entry' );
	}

	private isBreakpoint( index: number ): boolean
	{
		const step = this.run?.steps[ index ];
		if( step === undefined ) return false;
		const range = step.stmt.range;
		const lines = this.breakpoints.get( normalize( range.source.absoluteProjPath ) );
		return lines !== undefined && lines.has( range.source.lineAt( range.start ) );
	}

	private hasStepAt( file: string | undefined, line: number ): boolean
	{
		if( file === undefined || this.run === undefined ) return true;
		const target = normalize( file );
		return this.run.steps.some( s =>
			normalize( s.stmt.range.source.absoluteProjPath ) === target &&
			s.stmt.range.source.lineAt( s.stmt.range.start ) === line
		);
	}

	private stopped( reason: string ): void
	{
		// values are looked up again at every stop
		this.refs.clear();
		this.nextRef = 1;
		const step = this.run?.steps[ this.current ];
		const body: DebugProtocol.StoppedEvent['body'] = { reason, threadId: 1, allThreadsStopped: true };
		if( reason === 'exception' ) {
			body.description = 'evaluation failed here';
			body.text = this.errorMessage();
		}
		else if( step !== undefined ) body.description = `step ${step.index + 1} of ${this.run!.steps.length}`;
		this.event( 'stopped', body );
	}

	/** the frames of the current step: index 0 is the step itself */
	private frames(): { name: string, stmt: DebugStmt | undefined, frame: DebugFrame, state: number }[]
	{
		const run = this.requireRun();
		const step = run.steps[ this.current ];
		const stack = run.stackAt( this.current );
		return stack.map( ( f, k ) => ({
			name: f.name,
			stmt: f.stmt,
			frame: f.frame,
			// a caller is shown as it was when it made the call
			state: k === 0 ? step.state : callState( stack[ k - 1 ].frame ),
		}));
	}

	private stackTrace(): DebugProtocol.StackTraceResponse['body']
	{
		const frames = this.frames().map( ( f, id ) => {
			if( f.stmt === undefined ) return { id, name: f.name, line: 0, column: 0 };
			const r = f.stmt.range;
			const src = r.source;
			const line = src.lineAt( r.start );
			const column = src.columnAt();
			const endLine = src.lineAt( r.end );
			const endColumn = src.columnAt();
			const file = src.absoluteProjPath;
			return {
				id,
				name: f.frame.fn.kind === 'loop' ? `${f.name} (iteration ${f.frame.iteration})` : f.name,
				source: { name: path.basename( file ), path: file },
				line, column, endLine, endColumn,
			};
		});
		return { stackFrames: frames, totalFrames: frames.length };
	}

	private scopes( frameId: number ): DebugProtocol.Scope[]
	{
		const run = this.requireRun();
		const f = this.frames()[ frameId ];
		if( f === undefined || f.stmt === undefined ) return [];
		const vars = run.variables( f.frame, f.stmt, f.state );
		const home = functionOf( f.frame );
		const local = vars.filter( v => functionOfVar( v ) === home );
		const outer = vars.filter( v => functionOfVar( v ) !== home );
		const scopes = [{ name: 'Locals', presentationHint: 'locals', variablesReference: this.ref( () => local.map( v => this.variable( v ) ) ), expensive: false }];
		if( outer.length > 0 ) scopes.push({ name: 'Outer', presentationHint: 'locals', variablesReference: this.ref( () => outer.map( v => this.variable( v ) ) ), expensive: false });
		if( frameId === 0 ) {
			const declared = run.declaredAt( this.current );
			const step = run.steps[ this.current ];
			// the `return` that ends a call shows what it returned
			const returned = step.returned !== undefined
				? [ this.nodeVariable( '(returns)', decodeValue( step.returned, functionOf( step.frame ).returnType ), typeName( functionOf( step.frame ).returnType ), '(returns)' ) ]
				: [];
			if( declared.length > 0 || returned.length > 0 ) scopes.unshift({
				name: 'Declared here',
				presentationHint: 'locals',
				variablesReference: this.ref( () => declared.map( v => this.variable( v ) ).concat( returned ) ),
				expensive: false,
			});
		}
		return scopes;
	}

	private variable( v: DebugVariable ): DebugProtocol.Variable
	{
		if( v.status !== 'value' || v.value === undefined ) return { name: v.v.name, value: `<${v.status}>`, type: typeName( v.v.type ), variablesReference: 0 };
		return this.nodeVariable( v.v.name, decodeValue( v.value, v.v.type ), typeName( v.v.type ), v.v.name );
	}

	private nodeVariable( name: string, node: ValueNode, type: string | undefined, evaluateName: string ): DebugProtocol.Variable
	{
		const children = valueChildren( node );
		return {
			name,
			value: formatValue( node, SHORT ),
			...( type ? { type } : {} ),
			evaluateName,
			variablesReference: children.length === 0 ? 0 : this.ref( () => children.map( c =>
				this.nodeVariable( c.name, c.node, undefined, /^\d+$/.test( c.name ) ? `${evaluateName}[${c.name}]` : `${evaluateName}.${c.name}` )
			)),
		};
	}

	/** `name`, `name.field`, `name[0]`: a variable in scope, or part of its value */
	private evaluate( expression: string, frameId: number ): DebugProtocol.EvaluateResponse['body']
	{
		const run = this.requireRun();
		const f = this.frames()[ frameId ];
		if( f === undefined || f.stmt === undefined ) throw new Error( 'no frame' );
		const parts = expression.trim().match( /[A-Za-z_$][A-Za-z0-9_$]*|\[\d+\]/g );
		if( parts === null || parts.length === 0 ) throw new Error( `cannot evaluate '${expression}': only variables and their fields` );
		const vars = run.variables( f.frame, f.stmt, f.state ).concat( frameId === 0 ? run.declaredAt( this.current ) : [] );
		const v = vars.find( x => x.v.name === parts[0] );
		if( v === undefined ) throw new Error( `'${parts[0]}' is not in scope here` );
		if( v.status !== 'value' || v.value === undefined ) return { result: `<${v.status}>`, variablesReference: 0 };
		let node = decodeValue( v.value, v.v.type );
		for( const p of parts.slice( 1 ) ) {
			const key = p.startsWith( '[' ) ? p.slice( 1, -1 ) : p;
			const child = valueChildren( node ).find( c => c.name === key );
			if( child === undefined ) throw new Error( `'${key}' is not part of the value` );
			node = child.node;
		}
		const variable = this.nodeVariable( expression, node, parts.length === 1 ? typeName( v.v.type ) : undefined, expression );
		return { result: formatValue( node, { maxDepth: 4, maxItems: 16, maxBytes: 64 } ), type: variable.type, variablesReference: variable.variablesReference };
	}

	private errorMessage(): string
	{
		// a failed evaluation's result is the machine's error, with its message
		const result = this.run?.recording.result as { msg?: unknown } | undefined;
		return typeof result?.msg === 'string' ? result.msg : 'the evaluation failed';
	}

	private summary(): string
	{
		const run = this.requireRun();
		const rec = run.recording;
		const budget = `cpu ${rec.budgetSpent.cpu}, mem ${rec.budgetSpent.mem}`;
		const outcome = rec.failed ? `failed${run.failedStep >= 0 ? ` at step ${run.failedStep + 1}` : ''}: ${this.errorMessage()}` : 'passed';
		return `${run.steps.length} steps, ${outcome} (${budget})`;
	}

	private ref( items: () => DebugProtocol.Variable[] ): number
	{
		const id = this.nextRef++;
		this.refs.set( id, items );
		return id;
	}

	private respond( req: Message, body?: unknown, message?: string ): void
	{
		this.send({
			seq: this.seq++,
			type: 'response',
			request_seq: req.seq,
			command: req.command,
			success: message === undefined,
			...( message !== undefined ? { message } : {} ),
			...( body !== undefined ? { body } : {} ),
		});
	}

	private event( event: string, body?: unknown ): void
	{
		this.send({ seq: this.seq++, type: 'event', event, ...( body !== undefined ? { body } : {} ) });
	}

	private output( text: string, category: string = 'console' ): void
	{
		this.event( 'output', { category, output: text } );
	}
}

/** the state a frame was entered at: its caller is shown as it was then */
function callState( frame: DebugFrame ): number
{
	let f = frame;
	while( f.fn.kind === 'loop' && f.parent !== undefined ) f = f.parent;
	return f.entryState;
}

function functionOf( frame: DebugFrame ) {
	let fn = frame.fn;
	while( fn.kind === 'loop' && fn.parent !== undefined ) fn = fn.parent;
	return fn;
}

function functionOfVar( v: DebugVariable ) {
	let fn = v.v.fn;
	while( fn.kind === 'loop' && fn.parent !== undefined ) fn = fn.parent;
	return fn;
}

function normalize( file: string ): string
{
	return path.resolve( file );
}

/** compiles the project with debug information and records the evaluation `args` asks for */
export async function loadRun( args: PebbleLaunchArgs ): Promise<Loaded>
{
	const cwd = args.cwd ?? process.cwd();
	const io = createFsCompilerIoApi();
	if( args.evaluation !== undefined ) {
		const file = path.resolve( cwd, args.evaluation );
		const ev = parseSavedEvaluation( fs.readFileSync( file, 'utf-8' ) );
		// any file of the project locates its config; without one, the working directory's
		const anchor = args.file !== undefined ? path.resolve( cwd, args.file ) : path.join( cwd, 'pebble.config.json' );
		const root = projectRootOf( anchor );
		const options = projectCompilerOptions( anchor );
		const compiler = new Compiler( io, { ...options, root, entry: path.resolve( root, options.entry ?? './src/index.pebble' ), silent: true } );
		const { run } = await compiler.debugScript({
			term: savedEvaluationTerm( ev ),
			version: ev.program.version,
			// as the machine ran with it, in the JSON form `savedEvaluationToJson` wrote
			costModel: ev.costModel as RecordEvaluationOptions['costModel'],
			budget: ev.budget,
			maxStates: args.maxStates,
		});
		const what = [ ev.purpose, ev.index !== undefined ? `#${ev.index}` : undefined, ev.scriptHash ].filter( x => x !== undefined ).join( ' ' );
		return { run, title: `${what || path.basename( file )} (${path.relative( root, file )})` };
	}
	if( args.test === undefined || args.file === undefined ) throw new Error( 'a pebble launch needs "test" and "file", or "evaluation"' );
	const file = path.resolve( cwd, args.file );
	const root = projectRootOf( file );
	const compiler = new Compiler( io, { ...projectCompilerOptions( file ), root, entry: file, silent: true } );
	const { test, run } = await compiler.debugTest({ name: args.test, maxStates: args.maxStates });
	if( run === undefined ) throw new Error( `test "${test.name}" could not run: ${test.skippedReason ?? test.iterations[0]?.error?.msg ?? 'unknown reason'}` );
	return { run, title: `test ${test.name} (${path.relative( root, file )})` };
}
