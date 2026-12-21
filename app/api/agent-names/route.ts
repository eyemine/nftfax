/// GET /api/agent-names?collection=chonk&ids=1,2,3 — batch agent display
/// names for directory badges. Server-side so lookups share the cache in
/// app/lib/agent-names.ts. Covers every collection the resolver knows:
/// normie (trait-derived), chonk / deadfellaz / pow (ERC-8217 registrations).
import { NextRequest, NextResponse } from 'next/server';
import { agentName } from '@/app/lib/agent-names';

export async function GET(req: NextRequest) {
  const collection = (req.nextUrl.searchParams.get('collection') || '').toLowerCase();
  const ids = (req.nextUrl.searchParams.get('ids') || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s))
    .slice(0, 100);
  const names: Record<string, string> = {};
  await Promise.all(ids.map(async (id) => {
    const name = await agentName(collection, id);
    if (name) names[id] = name;
  }));
  return NextResponse.json({ names });
}
