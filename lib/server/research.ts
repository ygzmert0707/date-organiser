import { createAi } from '../ai-core';
import { getInstallationOpenAiKey } from './installation-config';
import { adminClient } from './supabase';
import { createResearch } from './research-core';

const ai = createAi({
  getApiKey: getInstallationOpenAiKey,
  fastModel: process.env.OPENAI_MODEL || 'gpt-6-luna',
  researchModel: process.env.OPENAI_RESEARCH_MODEL || 'gpt-6.1-terra',
});

const research = createResearch({ adminClient, ai });

export const beginResearch = research.beginResearch;
export const researchJobs = research.researchJobs;

export const cancelResearch = research.cancelResearch;
