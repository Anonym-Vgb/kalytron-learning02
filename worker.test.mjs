import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

const UID = '6a7b9c10-1234-4abc-8def-1234567890ab';
const SESSION = '7b8c9d10-2345-4bcd-8efa-1234567890ab';
const ENV = {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_ANON_KEY: 'anon-public-key',
  LIVEKIT_API_KEY: 'lk_test_key',
  LIVEKIT_API_SECRET: 'lk_test_secret',
  LIVEKIT_WS_URL: 'wss://example.livekit.cloud',
  APP_ORIGIN: 'https://kalytron.test',
  ASSETS: { fetch: async () => new Response('static asset') }
};

function decodeJwt(token) {
  const payload = token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
  return JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
}

async function withFetchMock(role, accessAllowed=true, fn) {
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init={}) => {
    const address = String(url);
    if (address.endsWith('/auth/v1/user')) {
      if (init.headers?.authorization !== 'Bearer valid-user-token') return new Response('unauthorized', {status:401});
      return Response.json({id:UID,email:'user@example.com'});
    }
    if (address.endsWith('/rest/v1/rpc/get_live_session_access')) {
      if (!accessAllowed) return new Response('SESSION_ACCESS_DENIED', {status:403});
      const input = JSON.parse(init.body);
      assert.equal(input.p_session_id, SESSION);
      return Response.json({user_id:UID,role,display_name:'Utilisateur Test',room_name:'kl-room-from-database'});
    }
    throw new Error(`Unexpected URL: ${address}`);
  };
  try { return await fn(); } finally { globalThis.fetch = previous; }
}

function request(body, authorization='Bearer valid-user-token') {
  return new Request('https://kalytron.test/api/livekit/token', {
    method:'POST', headers:{'content-type':'application/json','authorization':authorization,'origin':'https://kalytron.test'}, body:JSON.stringify(body)
  });
}

test('a student gets camera and microphone but no screen sharing', async () => {
  await withFetchMock('student', true, async () => {
    const response = await worker.fetch(request({sessionId:SESSION}), ENV);
    assert.equal(response.status, 200);
    const body = await response.json();
    const claims = decodeJwt(body.token);
    assert.equal(body.roomName, 'kl-room-from-database');
    assert.equal(claims.sub, UID);
    assert.deepEqual(claims.video.canPublishSources, ['camera','microphone']);
    assert.equal(claims.video.room, 'kl-room-from-database');
  });
});

test('a teacher can share screen and administer their room', async () => {
  await withFetchMock('teacher', true, async () => {
    const response = await worker.fetch(request({sessionId:SESSION}), ENV);
    const body = await response.json();
    const claims = decodeJwt(body.token);
    assert.equal(response.status, 200);
    assert.equal(claims.video.roomAdmin, true);
    assert.ok(claims.video.canPublishSources.includes('screen_share'));
  });
});

test('a non-enrolled user is rejected before a LiveKit token is issued', async () => {
  await withFetchMock('student', false, async () => {
    const response = await worker.fetch(request({sessionId:SESSION}), ENV);
    assert.equal(response.status, 403);
  });
});

test('missing bearer token is rejected', async () => {
  const response = await worker.fetch(request({sessionId:SESSION}, ''), ENV);
  assert.equal(response.status, 401);
});

test('an arbitrary room name cannot be supplied by the client', async () => {
  await withFetchMock('student', true, async () => {
    const response = await worker.fetch(request({sessionId:SESSION,roomName:'attacker-room'}), ENV);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.roomName, 'kl-room-from-database');
  });
});

test('invalid session id is rejected', async () => {
  const response = await worker.fetch(request({sessionId:'not-a-uuid'}), ENV);
  assert.equal(response.status, 400);
});

test('only the configured origin can request a token', async () => {
  const req = new Request('https://kalytron.test/api/livekit/token', {method:'POST',headers:{'content-type':'application/json','authorization':'Bearer valid-user-token','origin':'https://evil.test'},body:JSON.stringify({sessionId:SESSION})});
  const response = await worker.fetch(req, ENV);
  assert.equal(response.status, 403);
});

test('push webhook authenticates and encrypts a notification for a stored subscription', async () => {
  const previous=globalThis.fetch;
  const privateJwk={"kty":"EC","crv":"P-256","x":"nGQ3jSEBYgX_yOQM1lGvQ3TKmplBarMHYCNV_9MItlY","y":"5jOWEOt0LmQ3sgxhXQ9T8-H0OYY0pe7bjfpFtRvc8mc","d":"-dtHrm-mK6Dgh04soWlfa-Lq6krtFi-khLHVqXIQaR4","ext":true,"key_ops":["sign"]};
  let pushCalled=false;
  globalThis.fetch=async (url,init={})=>{
    const address=String(url);
    if(address.includes('/rest/v1/push_subscriptions'))return Response.json([{id:'sub-1',endpoint:'https://push.example.test/send/abc',p256dh:'BL9Pv7sTTn0VeFwd4959ePtboUxFepu2S1P8KNzjblQ5i9jyY1t7G5wjDRQjm-uwIMLVNX-IzKelQfzR9DNGxaw',auth:'AAAAAAAAAAAAAAAAAAAAAA'}]);
    if(address.startsWith('https://push.example.test/')){pushCalled=true;assert.equal(init.headers['content-encoding'],'aes128gcm');assert.match(init.headers.authorization,/^vapid t=/);assert.ok(init.body.byteLength>100);return new Response(null,{status:201});}
    throw new Error(`Unexpected URL: ${address}`);
  };
  try{
    const req=new Request('https://kalytron.test/api/push/webhook',{method:'POST',headers:{'content-type':'application/json','x-kalytron-webhook-secret':'webhook-test-secret'},body:JSON.stringify({type:'INSERT',table:'notifications',record:{user_id:UID,title:'Nouvelle demande',body:'Une notification test.',link:'/'}})});
    const env={SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'service-role-test',PUSH_WEBHOOK_SECRET:'webhook-test-secret',VAPID_PUBLIC_KEY:'BJxkN40hAWIF_8jkDNZRr0N0ypqZQWqzB2AjVf_TCLZW5jOWEOt0LmQ3sgxhXQ9T8-H0OYY0pe7bjfpFtRvc8mc',VAPID_PRIVATE_JWK:JSON.stringify(privateJwk),VAPID_SUBJECT:'mailto:admin@example.org'};
    const response=await worker.fetch(req,env);assert.equal(response.status,200);const result=await response.json();assert.equal(result.delivered,1);assert.equal(pushCalled,true);
  } finally {globalThis.fetch=previous;}
});
