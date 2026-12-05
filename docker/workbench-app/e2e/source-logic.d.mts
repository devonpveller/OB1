// Types for source-logic.mjs (the server's chunker and reader derivations, as the fake uses them).
export type Chunk = { idx: number; content: string };
export function chunkText(text: string): string[];
export function sectionsFor(content: string, chunks: Chunk[]): {
  sections: { name: string; level: number; first_chunk_idx: number | null }[];
  chunkSection: (string | null)[];
};
export function placeClaim(claimText: string, chunks: Chunk[]): { idx: number; span: { start: number; end: number } | null; overlap: number } | null;
