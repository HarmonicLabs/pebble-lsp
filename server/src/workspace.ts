import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import type { TextDocuments } from 'vscode-languageserver';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { Compiler } from '@harmoniclabs/pebble';
import type { CheckResult, CompilerIoApi } from '@harmoniclabs/pebble';
import { findProjectConfig, projectCompilerOptions, projectRootOf } from './project.js';

export const uriOf = ( file: string ): string => pathToFileURL( file ).toString();
export const fileOf = ( uri: string ): string | undefined => uri.startsWith( 'file:' ) ? fileURLToPath( uri ) : undefined;

/** a check of one file, the entry, and of what it imports */
export interface FileCheck {
	readonly entry: string;
	readonly result: CheckResult;
	/** each file the check read, and what it read: an open document's version, a file's mtime */
	readonly stamps: ReadonlyMap<string, string>;
}

/**
 * The files the server knows: open documents over the disk, checks of them that know what they
 * read (so they are reused until one of those files changes), and the projects they belong to.
 */
export class Workspace
{
	private readonly checks = new Map<string, FileCheck>();
	private readonly running = new Map<string, Promise<FileCheck>>();
	private readonly projectFiles = new Map<string, string[]>();

	constructor( readonly documents: TextDocuments<TextDocument> ) {}

	/**
	 * the open document of `file`: found by its path, since clients spell file URIs their own way
	 * (VS Code on Windows: `file:///c%3A/...`, where `uriOf` gives `file:///C:/...`)
	 */
	document( file: string ): TextDocument | undefined
	{
		const exact = this.documents.get( uriOf( file ) );
		if( exact ) return exact;
		for( const document of this.documents.all() ) if( fileOf( document.uri ) === file ) return document;
		return undefined;
	}

	/** the URI of `file`: the open document's own, else one made from its path */
	uriFor( file: string ): string
	{
		return this.document( file )?.uri ?? uriOf( file );
	}

	/** the text of `file`: the open document's, else the disk's */
	textOf( file: string ): string | undefined
	{
		const document = this.document( file );
		if( document ) return document.getText();
		try { return fs.readFileSync( file, 'utf-8' ); }
		catch { return undefined; }
	}

	/** what a check reading `file` now reads: the open document's version, or the file on disk */
	private stampOf( file: string ): string
	{
		const document = this.document( file );
		if( document ) return `v${document.version}`;
		try { const s = fs.statSync( file ); return `m${s.mtimeMs}:${s.size}`; }
		catch { return 'none'; }
	}

	private isCurrent( check: FileCheck ): boolean
	{
		for( const [ file, stamp ] of check.stamps ) if( this.stampOf( file ) !== stamp ) return false;
		return true;
	}

	/** the last check of `entry` if none of the files it read changed since */
	cached( entry: string ): FileCheck | undefined
	{
		const check = this.checks.get( entry );
		return check && this.isCurrent( check ) ? check : undefined;
	}

	/** the last check of `entry`, current or not */
	last( entry: string ): FileCheck | undefined
	{
		return this.checks.get( entry );
	}

	/** a current check of `entry`: the cached one, else a new one */
	async current( entry: string ): Promise<FileCheck>
	{
		return this.cached( entry ) ?? await this.check( entry );
	}

	/** checks `entry` with the texts as they are now (one check at a time per entry) */
	check( entry: string ): Promise<FileCheck>
	{
		const pending = this.running.get( entry );
		if( pending ) return pending.then( done => this.isCurrent( done ) ? done : this.check( entry ) );
		const run = this.runCheck( entry ).finally( () => this.running.delete( entry ) );
		this.running.set( entry, run );
		return run;
	}

	private async runCheck( entry: string ): Promise<FileCheck>
	{
		const stamps = new Map<string, string>();
		stamps.set( entry, this.stampOf( entry ) );
		const config = findProjectConfig( entry );
		if( config ) stamps.set( config, this.stampOf( config ) );
		const compiler = new Compiler( this.io( stamps ), projectCompilerOptions( entry ) );
		const result = await compiler.check({ entry, root: projectRootOf( entry ) + path.sep });
		const check: FileCheck = { entry, result, stamps };
		this.checks.set( entry, check );
		return check;
	}

	/** the compiler's IO for anything else (running tests): open documents over the disk */
	compilerIo(): CompilerIoApi
	{
		return this.io( new Map() );
	}

	/** a check of `entry` reading the texts of `overlay` instead of the files' (an edit, before it is made) */
	async checkWith( entry: string, overlay: ReadonlyMap<string, string> ): Promise<CheckResult>
	{
		const compiler = new Compiler( this.io( new Map(), overlay ), projectCompilerOptions( entry ) );
		return await compiler.check({ entry, root: projectRootOf( entry ) + path.sep });
	}

	/** the compiler's IO: reads open documents and files, records what it read in `stamps` */
	private io( stamps: Map<string, string>, overlay?: ReadonlyMap<string, string> ): CompilerIoApi
	{
		return {
			stdout: { write() {} },
			stderr: { write() {} },
			readFile: ( file: string ) => {
				const edited = overlay?.get( file );
				if( edited !== undefined ) return edited;
				const text = this.textOf( file );
				stamps.set( file, this.stampOf( file ) );
				return text;
			},
			writeFile: () => {},
			exsistSync: ( file: string ) => this.document( file ) !== undefined || fs.existsSync( file ),
			listFiles: ( dir: string ) => {
				try { return fs.readdirSync( dir ); }
				catch { return undefined; }
			},
			reportDiagnostic: () => {},
		};
	}

	/** the entries whose last check read `file` */
	readersOf( file: string ): string[]
	{
		const entries: string[] = [];
		for( const [ entry, check ] of this.checks ) if( check.stamps.has( file ) ) entries.push( entry );
		return entries;
	}

	/** forgets the check of `entry` */
	forget( entry: string ): void
	{
		this.checks.delete( entry );
	}

	/**
	 * The Pebble files of the project `file` belongs to: under the folder of its
	 * `pebble.config.json`, without `node_modules`, the output folder and hidden folders. A file
	 * in no project is a project with the files of its folder.
	 */
	filesOfProject( file: string ): string[]
	{
		const config = findProjectConfig( file );
		const root = config ? path.dirname( config ) : path.dirname( file );
		const cached = this.projectFiles.get( root );
		if( cached ) return cached;
		let outDir: string | undefined = undefined;
		if( config ) try {
			const out = JSON.parse( fs.readFileSync( config, 'utf-8' ) ).outDir;
			if( typeof out === 'string' ) outDir = path.resolve( root, out );
		} catch {
			// a config that does not parse names no output folder (the checks use the defaults)
		}
		const files: string[] = [];
		const walk = ( dir: string, deep: boolean ) => {
			let entries: fs.Dirent[];
			try { entries = fs.readdirSync( dir, { withFileTypes: true } ); }
			catch { return; }
			for( const e of entries )
			{
				const p = path.join( dir, e.name );
				if( e.isDirectory() )
				{
					if( deep && e.name !== 'node_modules' && !e.name.startsWith( '.' ) && p !== outDir ) walk( p, deep );
				}
				else if( e.isFile() && e.name.endsWith( '.pebble' ) ) files.push( p );
			}
		};
		walk( root, config !== undefined );
		if( !files.includes( file ) && file.endsWith( '.pebble' ) ) files.push( file );
		files.sort();
		this.projectFiles.set( root, files );
		return files;
	}

	/** a file was created or deleted: the project lists are read again */
	forgetProjects(): void
	{
		this.projectFiles.clear();
	}

	/** current checks of every file of the project of `file`, each as the entry */
	async checksOfProject( file: string ): Promise<FileCheck[]>
	{
		const checks: FileCheck[] = [];
		for( const f of this.filesOfProject( file ) ) checks.push( await this.current( f ) );
		return checks;
	}
}
