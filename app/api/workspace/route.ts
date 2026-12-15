import { NextResponse } from 'next/server';
import { configured, userClient, adminClient } from '@/lib/server/supabase';
import { beginResearch, researchJobs, cancelResearch } from '@/lib/server/research';
import { classifyIdea, generateDateCards, hasOpenAiKey, replyToPlanChat, suggestDateIdea } from '@/lib/ai';
import { createWorkspaceApi } from '@/lib/server/workspace-api';
import { getInstallationOpenAiKey } from '@/lib/server/installation-config';
import { createIdeaMemoryResponses, createIdeaMemoryStore, pollIdeaMemoryOnGet } from '@/lib/server/idea-memory';

const workspaceApi = createWorkspaceApi({
  userClient,
  adminClient,
  ai: { hasOpenAiKey, classifyIdea, replyToPlanChat, suggestDateIdea, generateDateCards },
  research: { beginResearch, researchJobs, cancelResearch },
  pollIdeaMemory: (db, workspaceId, ideas) => {
    const apiKey = getInstallationOpenAiKey();
    return apiKey ? pollIdeaMemoryOnGet({ workspaceId, ideas, store: createIdeaMemoryStore(db),
      responses: () => createIdeaMemoryResponses(apiKey) }) : Promise.resolve(false);
  },
  pushPublicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || null,
});

export async function GET() {
  if (!configured()) {
    const demoSetting = process.env.ALLOW_DEMO_MODE;
    const demoEnabled = demoSetting === 'true' || (demoSetting === undefined && process.env.NODE_ENV !== 'production');
    if (demoEnabled) return NextResponse.json({ mode: 'demo' });
    return NextResponse.json({ setupRequired: true, error: 'This installation needs setup.' }, { status: 503 });
  }
  return workspaceApi.GET();
}

export async function POST(request: Request) {
  if (!configured()) return NextResponse.json({ error: 'The server is not configured yet.' }, { status: 503 });
  return workspaceApi.POST(request);
}
