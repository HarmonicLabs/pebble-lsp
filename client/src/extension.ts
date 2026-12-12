import * as path from 'path';
import {
	commands,
	debug,
	languages,
	window,
	workspace,
	CodeLens,
	DebugAdapterExecutable,
	DebugConfiguration,
	ExtensionContext,
	Range,
	Uri,
	WorkspaceFolder,
} from 'vscode';

import {
	ExecuteCommandRequest,
	LanguageClient,
	LanguageClientOptions,
	ServerOptions,
	TransportKind,
} from 'vscode-languageclient/node';

let client: LanguageClient;

export function activate(context: ExtensionContext) {
	// the server, bundled with the compiler (`npm run bundle`): JavaScript only, so it runs in
	// VS Code's own runtime, on any system, with no Node.js installed
	const serverModule = context.asAbsolutePath( path.join( 'server', 'dist', 'server.cjs' ) );
	const serverOptions: ServerOptions = {
		run: { module: serverModule, transport: TransportKind.ipc },
		debug: { module: serverModule, transport: TransportKind.ipc, options: { execArgv: [ '--nolazy', '--inspect=6009' ] } },
	};

	const clientOptions: LanguageClientOptions = {
		documentSelector: [{ scheme: 'file', language: 'pebble' }],
		synchronize: {
			// a file changed outside the editor (saved elsewhere, a git checkout, a project's options):
			// the open files reading it are checked again
			fileEvents: workspace.createFileSystemWatcher( '**/{*.pebble,pebble.config.json}' ),
		},
	};

	// Create the language client and start the client.
	client = new LanguageClient(
		'pebble-lsp',
		'Pebble Language Server',
		serverOptions,
		clientOptions
	);

	// Start the client. This will also launch the server
	client.start();

	// runs the tests of the open file; failures show where they failed (sourcemaps)
	context.subscriptions.push( commands.registerCommand( 'pebble.runTests', async () => {
		const document = window.activeTextEditor?.document;
		if( !document || document.languageId !== 'pebble' ) {
			window.showWarningMessage( 'Pebble: open a .pebble file to run its tests' );
			return;
		}
		const summary = await client.sendRequest( ExecuteCommandRequest.type, {
			command: 'pebble.server.runTests',
			arguments: [ document.uri.toString() ],
		});
		if( summary?.error ) window.showErrorMessage( `Pebble tests: ${summary.error}` );
		else if( summary?.failed > 0 ) window.showWarningMessage( `Pebble tests: ${summary.failed} failed, ${summary.passed} passed` );
		else window.showInformationMessage( `Pebble tests: ${summary?.passed ?? 0} passed` );
	}));

	registerDebugger( context );
}

/**
 * The `pebble` debugger: the adapter (`server/dist/debugAdapter.cjs`) records the whole
 * evaluation first, so it steps backwards as well as forwards. It runs in a process of its own,
 * on VS Code's runtime, so a long evaluation does not hold up the editor. A "Debug test" lens
 * sits above every test; F5 without a launch configuration debugs the test the cursor is in.
 */
function registerDebugger( context: ExtensionContext ) {
	const adapter = context.asAbsolutePath( path.join( 'server', 'dist', 'debugAdapter.cjs' ) );
	context.subscriptions.push( debug.registerDebugAdapterDescriptorFactory( 'pebble', {
		createDebugAdapterDescriptor: () => new DebugAdapterExecutable(
			process.execPath, [ adapter ], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
		),
	}));

	context.subscriptions.push( debug.registerDebugConfigurationProvider( 'pebble', {
		resolveDebugConfiguration( folder: WorkspaceFolder | undefined, config: DebugConfiguration ) {
			// no launch.json: the test under the cursor
			if( !config.type && !config.request && !config.name ) {
				const at = testAtCursor();
				if( at === undefined ) {
					window.showWarningMessage( 'Pebble: put the cursor in a test to debug it' );
					return undefined;
				}
				return { type: 'pebble', request: 'launch', name: `Debug test ${at.name}`, file: at.file, test: at.name, cwd: folder?.uri.fsPath };
			}
			if( config.request === 'launch' && !config.test && !config.evaluation ) {
				const at = testAtCursor();
				if( at !== undefined ) {
					config.test = at.name;
					config.file = config.file || at.file;
				}
			}
			if( !config.cwd && folder !== undefined ) config.cwd = folder.uri.fsPath;
			return config;
		},
	}));

	context.subscriptions.push( languages.registerCodeLensProvider( { language: 'pebble', scheme: 'file' }, {
		provideCodeLenses( document ) {
			const lenses: CodeLens[] = [];
			const text = document.getText();
			for( const m of text.matchAll( TEST_DECL ) ) {
				const pos = document.positionAt( m.index! + m[0].indexOf( 'test' ) );
				lenses.push(
					new CodeLens( new Range( pos, pos ), {
						title: 'Debug test',
						command: 'pebble.debugTest',
						arguments: [ document.uri.fsPath, m[1] ],
					}),
					new CodeLens( new Range( pos, pos ), {
						title: 'Profile test',
						command: 'pebble.profileTest',
						arguments: [ document.uri.toString(), m[1] ],
					})
				);
			}
			return lenses;
		},
	}));

	const profilerOutput = window.createOutputChannel( 'Pebble Profiler' );
	context.subscriptions.push( profilerOutput );

	context.subscriptions.push( commands.registerCommand( 'pebble.profileTest', async ( uriString?: string, name?: string ) => {
		if( !uriString || !name ) {
			const at = testAtCursor();
			if( at === undefined ) {
				window.showWarningMessage( 'Pebble: put the cursor in a test to profile it' );
				return;
			}
			uriString = Uri.file( at.file ).toString();
			name = at.name;
		}
		const result = await client.sendRequest( ExecuteCommandRequest.type, {
			command: 'pebble.server.profileTest',
			arguments: [ uriString, name ],
		});
		if( result?.error ) {
			window.showErrorMessage( `Pebble profile: ${result.error}` );
			return;
		}
		profilerOutput.clear();
		profilerOutput.appendLine( result?.text ?? '' );
		profilerOutput.show( true );
	}));

	context.subscriptions.push( commands.registerCommand( 'pebble.debugTest', async ( file?: string, name?: string ) => {
		if( !file || !name ) {
			const at = testAtCursor();
			if( at === undefined ) {
				window.showWarningMessage( 'Pebble: put the cursor in a test to debug it' );
				return;
			}
			file = at.file;
			name = at.name;
		}
		const folder = workspace.getWorkspaceFolder( Uri.file( file ) );
		await debug.startDebugging( folder, {
			type: 'pebble',
			request: 'launch',
			name: `Debug test ${name}`,
			file,
			test: name,
			cwd: folder?.uri.fsPath,
		});
	}));
}

/** `test name(` at the start of a line */
const TEST_DECL = /^[ \t]*test[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(/gm;

/** the test declared at or above the cursor of the active pebble editor */
function testAtCursor(): { file: string, name: string } | undefined {
	const editor = window.activeTextEditor;
	if( editor === undefined || editor.document.languageId !== 'pebble' ) return undefined;
	const offset = editor.document.offsetAt( editor.selection.active );
	let found: string | undefined = undefined;
	for( const m of editor.document.getText().matchAll( TEST_DECL ) ) {
		if( m.index! > offset ) break;
		found = m[1];
	}
	return found === undefined ? undefined : { file: editor.document.uri.fsPath, name: found };
}

export function deactivate(): Thenable<void> | undefined {
	if (!client) {
		return undefined;
	}
	return client.stop();
}
