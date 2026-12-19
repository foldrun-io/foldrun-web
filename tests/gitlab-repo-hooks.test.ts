import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

process.env.FOLDRUN_DATA = fs.mkdtempSync(path.join(os.tmpdir(),"gitlab-hook-"));
process.env.FOLDRUN_SECRET_KEY = "gitlab-hook-test-key";
process.env.FOLDRUN_PUBLIC_API_URL = "https://api.example.test";
const db = await import("@/platform/db");
const queue = await import("@/platform/repo-push");
const connections = await import("@/platform/repo-connections");
const connect = await import("../server/repo-connect.ts");
const api = await import("../server/sign-in-providers.ts");
const { workspaceDir } = await import("@/lib/store");
const { writeRepoLink } = await import("@/platform/repo-links");

const conn = { id:"rc_aaaaaaaaaaaa", tenant:"gltest", provider:"gitlab" as const, repo:"org/app", host:"gitlab.test", brand:"foldrun" as const, createdBy:"gone", createdAt:"now", updatedAt:"now", account:null, accountType:null, externalId:"9", suspendedAt:null };
type Hook = Awaited<ReturnType<typeof queue.hooksForConnection>>[number];
let row: Hook | undefined;
let registration: { url:string; token:string; push_events:boolean };
const received: string[] = [];
let deleted = false;
let loseResponse = false;
let creates = 0;
mock.module("@/platform/db", {namedExports:{ ...db, databaseEnabled:() => true, withNamedLock:async (_key: string, f:()=>Promise<void>)=>f() }});
mock.module("@/platform/repo-push", {namedExports:{ ...queue, hooksForConnection:async()=>row ? [row] : [], hookById:async(id:string)=>row?.id === id ? row : undefined,
  saveHook:async (v: Hook)=>{row=v;}, forgetHook:async()=>{row=undefined;}, receivePush:async (_c: unknown, push: {sha:string})=>{received.push(push.sha); return {queued:1};} }});
mock.module("@/platform/repo-connections", {namedExports:{...connections, getRepoConnection:async()=>conn}});
mock.module("../server/repo-connect.ts", {namedExports:{...connect, gitlabTokenFor:async()=>({app:{base:"https://gitlab.test"},token:"scoped"})}});
mock.module("../server/sign-in-providers.ts", {namedExports:{...api, call:async (url:string, init:RequestInit)=>{
  assert.match(url,/^https:\/\/gitlab\.test\/api\/v4\/projects\/42\/hooks/);
  if(!init.method) return { status:200, body:[{id:18, url:registration.url}] };
  if(init.method==="DELETE"){ deleted=true; return {status:204,body:{}}; }
  registration=JSON.parse(String(init.body));
  if(init.method==="POST") {
    creates++;
    if(loseResponse) { loseResponse=false; throw new Error("Response interrupted"); }
  }
  return {status:init.method === "PUT" ? 200 : 201,body:{id:18}};
}}});
const hooks = await import("../server/gitlab-repo-hooks.ts");
const route = await import("../app/v1/repos/webhooks/gitlab/route.ts");

test("a GitLab hook belongs to one repository, repairs on relink and lasts until its last project unlinks", async()=>{
  await hooks.ensureGitlabHook(conn, "42", new NextRequest("https://untrusted.invalid"));
  assert.ok(row);
  assert.ok(registration.url.startsWith("https://api.example.test/v1/repos/webhooks/gitlab?hook="));
  assert.equal(registration.push_events,true);
  assert.ok(!JSON.stringify(row).includes(registration.token));
  const secret = registration.token;
  await hooks.ensureGitlabHook(conn,"42",new NextRequest("https://unexpected.test"));
  assert.equal(registration.token,secret);
  const send = (token:string, project_id:number) => route.POST(new NextRequest(registration.url,{method:"POST", headers:{"x-gitlab-token":token,"x-gitlab-event":"Push Hook","x-gitlab-event-uuid":"test"},body:JSON.stringify({object_kind:"push",ref:"refs/heads/main",after:"a".repeat(40),project_id,project:{path_with_namespace:"org/app"},user_username:"outside"})}));
  assert.equal((await send("x".repeat(43),42)).status,401);
  assert.equal((await send(secret,41)).status,400);
  assert.deepEqual(received,[]);
  assert.equal((await send(secret,42)).status,200);
  assert.deepEqual(received,["a".repeat(40)]);
  for(const name of ["one","two"]){
    fs.mkdirSync(workspaceDir(conn.tenant,name),{recursive:true});
    writeRepoLink(conn.tenant,name,{connectionId:conn.id,provider:"gitlab",repo:"org/app",repoId:"42",branch:"main",linkedBy:"editor",linkedAt:"now"});
  }
  await hooks.removeGitlabHooks(conn.tenant,conn.id,new NextRequest(registration.url),false,"one");
  assert.equal(deleted,false);
  await hooks.removeGitlabHooks(conn.tenant,conn.id,new NextRequest(registration.url),true);
  assert.equal(deleted,true);
  assert.equal((await send(secret,42)).status,401);
});


test("repair finds a registered hook after a lost response", async () => {
  row = undefined;
  creates = 0;
  loseResponse = true;
  const req = new NextRequest("https://api.example.test");
  await assert.rejects(hooks.ensureGitlabHook(conn, "42", req), /interrupted/);
  assert.equal((row as Hook | undefined)?.hookId, "");
  await hooks.ensureGitlabHook(conn, "42", req);
  assert.equal((row as Hook | undefined)?.hookId, "18");
  assert.equal(creates, 1);
});
