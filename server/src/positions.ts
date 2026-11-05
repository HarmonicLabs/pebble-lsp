import { Position, Range } from 'vscode-languageserver';

/** a range of a file the compiler read (its `SourceRange`, which the package does not export) */
export interface SourceRangeLike {
	readonly start: number;
	readonly end: number;
	readonly source: { readonly text: string; readonly absoluteProjPath: string };
}

/**
 * Line starts of a text, to turn the compiler's offsets into LSP positions and back. Both count
 * UTF-16 code units, the positions in lines and characters.
 */
export class LineIndex
{
	private readonly starts: number[] = [ 0 ];

	constructor( readonly text: string )
	{
		for( let i = 0; i < text.length; i++ )
		{
			const c = text.charCodeAt( i );
			if( c === 13 /* \r */ && text.charCodeAt( i + 1 ) === 10 ) i++;
			if( c === 10 || c === 13 ) this.starts.push( i + 1 );
		}
	}

	positionAt( offset: number ): Position
	{
		offset = Math.max( 0, Math.min( offset, this.text.length ) );
		let lo = 0, hi = this.starts.length - 1;
		while( lo < hi )
		{
			const mid = ( lo + hi + 1 ) >> 1;
			if( this.starts[ mid ] <= offset ) lo = mid;
			else hi = mid - 1;
		}
		return Position.create( lo, offset - this.starts[ lo ] );
	}

	offsetAt( position: Position ): number
	{
		if( position.line >= this.starts.length ) return this.text.length;
		const start = this.starts[ Math.max( 0, position.line ) ];
		const next = position.line + 1 < this.starts.length ? this.starts[ position.line + 1 ] : this.text.length;
		return Math.min( start + Math.max( 0, position.character ), next );
	}

	range( start: number, end: number ): Range
	{
		return Range.create( this.positionAt( start ), this.positionAt( end ) );
	}
}

/** line indexes of the texts the compiler read, by text: a check reads each file's once */
const indexes = new Map<string, LineIndex>();

export function lineIndexOf( text: string ): LineIndex
{
	let index = indexes.get( text );
	if( !index )
	{
		// texts of past checks are dropped; a handful of files are in use at once
		if( indexes.size > 64 ) indexes.clear();
		index = new LineIndex( text );
		indexes.set( text, index );
	}
	return index;
}

/** the LSP range of a compiler range, in the text the compiler read */
export function lspRange( range: SourceRangeLike ): Range
{
	return lineIndexOf( range.source.text ).range( range.start, range.end );
}
