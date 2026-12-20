/// GET /api/normie-names?ids=1,2,3 — batch trait-derived Normie agent names.
/// Server-side so the Normies API isn't hammered by browser fan-out (60/min)
/// and results share the 1h cache in app/lib/normie-name.ts.
import { NextRequest, NextResponse } from 'next/server';
import { normieName } from '@/app/lib/normie-name';

export async function GET(req: NextRequest) {
  const ids = (req.nextUrl.searchParams.get('ids') || '')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n >= 0)
    .slice(0, 100);
  const names: Record<string, string> = {};
  await Promise.all(ids.map(async (id) => {
    const name = await normieName(id);
    if (name) names[id] = name;
  }));
  return NextResponse.json({ names });
}
