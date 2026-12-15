import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const schema = await readFile(join(process.cwd(), 'supabase', 'schema.sql'), 'utf8');
    return new NextResponse(schema, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' },
    });
  } catch {
    return NextResponse.json({ error: 'The setup schema is unavailable.' }, {
      status: 503,
      headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' },
    });
  }
}
