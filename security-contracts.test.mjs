import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sql = (await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8')).toLowerCase();
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

test('public sign-up cannot choose an elevated role', () => {
  assert.match(sql, /values\s*\(new\.id,\s*new\.email,[\s\S]*?,\s*'student'\s*\)/i);
  assert.match(sql, /role text not null default 'student' check \(role in \('student','teacher','admin','owner'\)\)/i);
});

test('owner-only RPC protects direct role changes and the last owner', () => {
  assert.match(sql, /if auth\.uid\(\) is null or not public\.is_owner\(\) then raise exception 'owner_required'/i);
  assert.match(sql, /if v_old_role='owner' and p_new_role <> 'owner'[\s\S]*?if v_owner_count <= 1 then raise exception 'last_owner_protected'/i);
  assert.match(sql, /revoke update on public\.profiles from authenticated/i);
  assert.match(sql, /revoke update on public\.notifications from authenticated/i);
  assert.match(sql, /grant update\(read_at\) on public\.notifications to authenticated/i);
  assert.match(sql, /grant update\(display_name,avatar_url,bio\) on public\.profiles to authenticated/i);
});

test('sensitive RPCs are not executable by anon or PUBLIC', () => {
  assert.match(sql, /revoke execute on function public\.owner_set_user_role\(uuid,text,text\) from public, anon/i);
  assert.match(sql, /revoke execute on function public\.review_role_request\(uuid,text,text\) from public, anon/i);
  assert.match(sql, /grant execute on function public\.owner_set_user_role\(uuid,text,text\) to authenticated/i);
  assert.match(sql, /grant execute on function public\.review_role_request\(uuid,text,text\) to authenticated/i);
  assert.match(sql, /if r\.requested_role='admin' and v_actor_role <> 'owner' then raise exception 'owner_required_for_admin_role'/i);
});

test('demoted teachers lose course and LiveKit staff permissions', () => {
  assert.match(sql, /c\.teacher_id=auth\.uid\(\) and public\.current_role\(\)='teacher'/i);
  assert.match(sql, /public\.current_role\(\)='teacher' and \(s\.teacher_id=auth\.uid\(\) or c\.teacher_id=auth\.uid\(\)\)/i);
  assert.match(sql, /create policy courses_update_owner_teacher[\s\S]*?teacher_id=auth\.uid\(\) and public\.current_role\(\)='teacher'/i);
});

test('students cannot query answer-key rows directly', () => {
  assert.match(sql, /create policy quiz_questions_manage on public\.quiz_questions for all[\s\S]*?public\.can_manage_course/i);
  assert.match(sql, /create or replace function public\.get_quiz_questions[\s\S]*?jsonb_build_object\('id',q\.id,'prompt',q\.prompt,'options',q\.options,'points',q\.points\)/i);
  assert.match(sql, /create or replace function public\.submit_quiz[\s\S]*?q\.correct_option/i);
});

test('teacher progress view calculates completed lesson totals', () => {
  assert.match(app, /async function renderLearnerTracking\(\)[\s\S]*?lesson_progress[\s\S]*?completed\}\/\$\{total\}/i);
});

test('session history hides Join outside the allowed time window', () => {
  assert.match(app, /const canJoin=!ended&&now>=start-15\*60\*1000&&now<=end\+15\*60\*1000/i);
});
