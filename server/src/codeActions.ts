import * as path from 'path';
import { CodeAction, CodeActionKind, Diagnostic, TextEdit } from 'vscode-languageserver';
import { tokenize, Token } from '@harmoniclabs/pebble';
import { resolveImport } from './diagnostics.js';
import { lineIndexOf } from './positions.js';
import { uriOf, type Workspace } from './workspace.js';

/** "'X' is not defined" */
const NOT_DEFINED = 256;

/** the path an import in `importer` writes for `target`: relative, with `./` */
function importPath( importer: string, target: string ): string
{
	const rel = path.relative( path.dirname( importer ), target ).split( path.sep ).join( '/' );
	return rel.startsWith( '.' ) ? rel : './' + rel;
}

/**
 * For each name `file` uses and has not declared: an action importing it from each file of the
 * project exporting a declaration of that name. It goes into that file's import, if `file` has
 * one, else into a new import after the last one.
 */
export async function importActions( workspace: Workspace, file: string, diagnostics: Diagnostic[] ): Promise<CodeAction[]>
{
	const text = workspace.textOf( file );
	if( text === undefined ) return [];
	const index = lineIndexOf( text );
	const tokens = tokenize( text );
	const actions: CodeAction[] = [];
	for( const diagnostic of diagnostics )
	{
		if( diagnostic.code !== NOT_DEFINED ) continue;
		const name = text.slice( index.offsetAt( diagnostic.range.start ), index.offsetAt( diagnostic.range.end ) );
		if( !/^[A-Za-z_][A-Za-z0-9_]*$/.test( name ) ) continue;
		for( const candidate of workspace.filesOfProject( file ) )
		{
			if( candidate === file ) continue;
			const { result } = await workspace.current( candidate );
			const exported = result.symbols.declarationsOf( candidate ).some( s => s.exported && s.name === name && s.visibleIn.start === 0 );
			if( !exported ) continue;
			const spec = importPath( file, candidate );
			actions.push({
				title: `Import '${name}' from "${spec}"`,
				kind: CodeActionKind.QuickFix,
				diagnostics: [ diagnostic ],
				isPreferred: true,
				edit: { changes: { [ uriOf( file ) ]: [ importEdit( text, tokens, file, candidate, spec, name, index ) ] } },
			});
		}
	}
	return actions;
}

function importEdit( text: string, tokens: ReturnType<typeof tokenize>, file: string, target: string, spec: string, name: string, index: ReturnType<typeof lineIndexOf> ): TextEdit
{
	let lastImportEnd = -1;
	for( let i = 0; i < tokens.length; i++ )
	{
		if( tokens[i].kind !== Token.Import ) continue;
		// `import { a, b } from "x";`
		const close = tokens.findIndex( ( t, j ) => j > i && t.kind === Token.CloseBrace );
		const from = tokens[ close + 1 ], literal = tokens[ close + 2 ];
		if( close < 0 || from?.kind !== Token.From || literal?.kind !== Token.StringLiteral ) continue;
		const end = tokens[ close + 3 ]?.kind === Token.Semicolon ? tokens[ close + 3 ].end : literal.end;
		lastImportEnd = Math.max( lastImportEnd, end );
		if( resolveImport( file, text.slice( literal.start + 1, literal.end - 1 ) ) === target )
		{
			const before = tokens[ close - 1 ];
			const insert = before.kind === Token.OpenBrace ? ` ${name} ` : `, ${name}`;
			const at = before.kind === Token.Comma ? before.start : before.end;
			return TextEdit.insert( index.positionAt( at ), insert );
		}
	}
	const line = `import { ${name} } from "${spec}";`;
	if( lastImportEnd < 0 ) return TextEdit.insert( index.positionAt( 0 ), line + '\n' );
	return TextEdit.insert( index.positionAt( lastImportEnd ), '\n' + line );
}
