import { NextResponse } from 'next/server';
import { z } from 'zod';
import { configured,userClient } from '@/lib/server/supabase';
export async function POST(request:Request){
 if(!configured()) return NextResponse.json({error:'Open Setup to configure this space before signing in.'},{status:503});
 try { const body=z.object({email:z.string().email().max(254),password:z.string().min(1).max(256)}).parse(await request.json());
 const supabase=await userClient(); const {error}=await supabase.auth.signInWithPassword(body);
 if(error)return NextResponse.json({error:'Could not verify your sign-in details.'},{status:401});
 return NextResponse.json({ok:true}); }catch{return NextResponse.json({error:'Invalid sign-in details.'},{status:400})}
}
export async function DELETE(){if(!configured())return NextResponse.json({ok:true});const supabase=await userClient();await supabase.auth.signOut();return NextResponse.json({ok:true})}
