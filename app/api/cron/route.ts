import {NextResponse} from 'next/server';
import webpush from 'web-push';
import {adminClient,configured} from '@/lib/server/supabase';
import {getWorkspace} from '@/lib/server/workspace';
import { refreshDailySuggestion } from '@/lib/server/suggestion-history';
import {getInstallationOpenAiKey} from '@/lib/server/installation-config';
import {createIdeaMemoryResponses,createIdeaMemoryStore,runScheduledIdeaMemoryCycle} from '@/lib/server/idea-memory';
import {timingSafeEqual} from 'node:crypto';
export const runtime='nodejs';
function authorized(request:Request){const secret=process.env.CRON_SECRET;if(!secret||secret.length<24)return false;const actual=Buffer.from(request.headers.get('authorization')||'');const expected=Buffer.from(`Bearer ${secret}`);return actual.length===expected.length&&timingSafeEqual(actual,expected)}
export async function GET(request:Request){
 if(!authorized(request))return NextResponse.json({error:'Unauthorized'},{status:401});
 if(!configured())return NextResponse.json({error:'Cron is not configured'},{status:503});
 const subject=process.env.VAPID_SUBJECT, publicKey=process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, privateKey=process.env.VAPID_PRIVATE_KEY;
 const pushReady=Boolean(subject && publicKey && privateKey);
 if(subject && publicKey && privateKey) webpush.setVapidDetails(subject,publicKey,privateKey);
 const apiKey=getInstallationOpenAiKey();
 const responses=apiKey ? createIdeaMemoryResponses(apiKey) : null;
 const db=adminClient();let sent=0;let errors=0;
 try{
 const {data:workspaces,error}=await db.from('workspaces').select('id');if(error)throw error;
 for(const w of workspaces||[]){
  const {data:members,error:memberError}=await db.from('members').select('user_id').eq('workspace_id',w.id);if(memberError){errors++;continue}if(!members?.length)continue;
  const state=await getWorkspace(db,members[0].user_id);if(!state)continue;
  const workspace=state.workspace;
  if(responses){
   try {await runScheduledIdeaMemoryCycle({workspaceId:w.id,ideas:workspace.ideas,plans:workspace.plans,store:createIdeaMemoryStore(db),responses});}
   catch {errors++;}
  }
  let daily = workspace;
  try {
   if (await refreshDailySuggestion(db, w.id, workspace) && pushReady) {
    daily = (await getWorkspace(db, members[0].user_id))?.workspace ?? workspace;
   }
  } catch { errors++; continue; }
  if (!pushReady) continue;
  const recommendation = daily.suggestion;
  const active = recommendation?.publishedOn === daily.today
   && !daily.plans.some(plan => plan.suggestionIds?.includes(recommendation.id))
   ? recommendation : null;
  const cutoff=new Date(`${daily.today}T12:00:00Z`);cutoff.setUTCDate(cutoff.getUTCDate()+14);const horizon=cutoff.toISOString().slice(0,10);
  const {data:subscriptions,error:pushError}=await db.from('push_subscriptions').select('endpoint,user_id,subscription').eq('workspace_id',w.id);if(pushError){errors++;continue}
  for(const member of workspace.members){
   const subs=(subscriptions||[]).filter(s=>s.user_id===member.id);if(!subs.length)continue;
   const needs=!member.knownThrough||member.knownThrough<=horizon;
   for(const kind of [needs?'availability':null,active?'suggestion':null].filter((x):x is string=>Boolean(x))){
    const {data:claimed,error:claimError}=kind==='suggestion'&&active?await db.rpc('claim_suggestion_notification',{wid:w.id,uid:member.id,suggestion_id:active.id}):await db.rpc('claim_notification',{wid:w.id,uid:member.id,notice_kind:kind});if(claimError){errors++;continue}if(!claimed)continue;
    const payload=JSON.stringify(kind==='availability'?{title:'Update your calendar',body:'Update your available days and how far ahead your calendar is known.'}:{title:'A new idea is ready',body:'There is a new suggestion for you both.'});
    for(const sub of subs){try{const endpoint=new URL(sub.endpoint);if(endpoint.protocol!=='https:'||!['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'].some(host=>endpoint.hostname===host||endpoint.hostname.endsWith('.'+host))) {errors++;continue}await webpush.sendNotification({...sub.subscription,endpoint:sub.endpoint},payload);sent++}catch(e){const status=(e as {statusCode?:number}).statusCode;if(status===404||status===410)await db.from('push_subscriptions').delete().eq('endpoint',sub.endpoint);else errors++}}
   }
  }
 }
 return NextResponse.json({ok:errors===0,sent,errors},{status:errors?500:200});
 }catch{return NextResponse.json({error:'Cron failed'},{status:500})}
}

