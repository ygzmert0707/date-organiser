import { createAi, type PlanChatReplyInput, type ResearchPlanChatInput } from './ai-core';
import { getInstallationOpenAiKey } from './server/installation-config';

const FAST_MODEL = 'gpt-6-luna';
const RESEARCH_MODEL = 'gpt-6.1-terra';

export { AIServiceError, isTonightRequest } from './ai-core';
export type { PlanChatInput, PlanChatResult, PlanChatReplyInput, ResearchPlanChatInput } from './ai-core';

function getAi() {
  return createAi({
    getApiKey: getInstallationOpenAiKey,
    fastModel: process.env.OPENAI_MODEL || FAST_MODEL,
    researchModel: process.env.OPENAI_RESEARCH_MODEL || RESEARCH_MODEL,
  });
}

export const hasOpenAiKey = () => getAi().hasOpenAiKey();

export async function classifyIdea(input: Parameters<ReturnType<typeof createAi>['classifyIdea']>[0]) {
  return getAi().classifyIdea(input);
}

export async function startPlanResearch(input: ResearchPlanChatInput) {
  return getAi().startPlanResearch(input);
}

export async function pollPlanResearch(responseId: string) {
  return getAi().pollPlanResearch(responseId);
}

export async function cancelPlanResearch(responseId: string) {
  return getAi().cancelPlanResearch(responseId);
}

export async function forgetPlanResearch(responseId: string) {
  return getAi().forgetPlanResearch(responseId);
}

export async function replyToPlanChat(input: PlanChatReplyInput) {
  return getAi().replyToPlanChat(input);
}

export async function recommendTonight(workspace: Parameters<ReturnType<typeof createAi>['recommendTonight']>[0]) {
  return getAi().recommendTonight(workspace);
}

export async function suggestDateIdea(workspace: Parameters<ReturnType<typeof createAi>['suggestDateIdea']>[0]) {
  return getAi().suggestDateIdea(workspace);
}

export async function generateDateCards(...args: Parameters<ReturnType<typeof createAi>['generateDateCards']>) {
  return getAi().generateDateCards(...args);
}
