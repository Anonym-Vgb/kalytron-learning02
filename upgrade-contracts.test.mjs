import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = (await readFile(new URL('../supabase/upgrade_2_0_0.sql', import.meta.url), 'utf8')).toLowerCase();
const app = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8')).toLowerCase();
const worker = (await readFile(new URL('../worker.js', import.meta.url), 'utf8')).toLowerCase();
const sw = (await readFile(new URL('../public/sw.js', import.meta.url), 'utf8')).toLowerCase();

test('student enrolments stay pending until a course manager reviews them', () => {
  assert.match(migration, /with check \(student_id=auth\.uid\(\) and status='pending'/);
  assert.match(migration, /create or replace function public\.review_course_enrollment/);
  assert.match(migration, /revoke execute on function public\.review_course_enrollment\(uuid,text,text\) from public, anon/);
  assert.match(migration, /if not public\.can_manage_course\(e\.course_id\) then raise exception 'course_manager_required'/);
  assert.match(app, /status:'pending'/);
  assert.match(app, /les leçons, documents et évaluations restent verrouillés/);
});

test('role request rejection is not blocked by an elevated target role', () => {
  const rejectionBranch = migration.slice(migration.indexOf("if p_decision='approve'"), migration.indexOf('-- 2) course enrolment'));
  assert.match(rejectionBranch, /if v_old_role in \('admin','owner'\) and v_actor_role <> 'owner'/);
  assert.ok(rejectionBranch.indexOf("if p_decision='approve'") < rejectionBranch.indexOf("-- a rejection changes no role"));
  assert.match(rejectionBranch, /-- a rejection changes no role, so admins may safely reject any pending request/);
});

test('assessment supports QCM, exact response, ordering and a variable total', () => {
  assert.match(migration, /question_type in \('choice','exact','ordering'\)/);
  assert.match(migration, /v_total := v_total \+ q\.points/);
  assert.match(migration, /v_answer = q\.expected_order/);
  assert.match(app, /qcm — choisir une option/);
  assert.match(app, /réponse exacte — saisir un texte/);
  assert.match(app, /glisser-déposer — remettre dans l’ordre/);
  assert.doesNotMatch(app, /questions au format json/);
});

test('forum and general chat are persisted and protected by account status', () => {
  assert.match(migration, /create table if not exists public\.community_posts/);
  assert.match(migration, /create table if not exists public\.community_replies/);
  assert.match(migration, /create table if not exists public\.community_messages/);
  assert.match(migration, /p\.account_status='active'/);
  assert.match(app, /async function renderforum/);
  assert.match(app, /async function rendergeneralchat/);
});

test('owner moderation is server-side and uses Supabase Auth admin API', () => {
  assert.match(worker, /async function authenticateowner/);
  assert.match(worker, /profile\.role!=="owner"/);
  assert.match(worker, /\/auth\/v1\/admin\/users\//);
  assert.match(worker, /supabase_service_role_key/);
  assert.doesNotMatch(app, /supabase_service_role_key/);
});

test('push subscriptions and service worker notification events are present', () => {
  assert.match(migration, /create table if not exists public\.push_subscriptions/);
  assert.match(worker, /async function pushwebhook/);
  assert.match(worker, /content-encoding":"aes128gcm/);
  assert.match(sw, /addeventlistener\('push'/);
  assert.match(sw, /shownotification/);
});
