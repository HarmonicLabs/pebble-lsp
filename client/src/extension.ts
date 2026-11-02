import * as path from 'path';
import { commands, window, workspace, ExtensionContext } from 'vscode';

import {
	ExecuteCommandRequest,
	LanguageClient,
	LanguageClientOptions,
	ServerOptions,
} from 'vscode-languageclient/node';

let client: LanguageClient;

export function activate(context: ExtensionContext) {
	// The server is implemented in node
	const serverModule = context.asAbsolutePath(
		path.join('server', 'out', 'server.js')
	);

	// If the extension is launched in debug mode then the debug server options are used
	// Otherwise the run options are used
	// Use system Node to run the server (native modules like tree-sitter
	// need to match the Node ABI, not Electron's)
	const serverOptions: ServerOptions = {
		run: { command: 'node', args: [serverModule, '--stdio'] },
		debug: { command: 'node', args: [serverModule, '--stdio'] },
	};

	// Options to control the language client
	const clientOptions: LanguageClientOptions = {
		// Register the server for plain text documents
		documentSelector: [{ scheme: 'file', language: 'pebble' }],
		synchronize: {
			// Notify the server about file changes to '.clientrc files contained in the workspace
			fileEvents: workspace.createFileSystemWatcher('**/.clientrc')
		}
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
}

export function deactivate(): Thenable<void> | undefined {
	if (!client) {
		return undefined;
	}
	return client.stop();
}
