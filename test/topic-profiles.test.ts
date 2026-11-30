import {test} from 'node:test';
import assert from 'node:assert/strict';
import {type Reader} from '../src/access.js';
import {defaultLogicalProfile,runtimeProfile} from '../src/stores/runtime-profile.js';

test('a group and its topics run in one runtime profile, the one Hermes derives from the same claims',()=>{
  // One profile per group (ADR-0330): a topic's pass names the group as its scope and the topic as its space.
  const binding={generation:'11111111-1111-1111-1111-111111111111',epoch:5} as Parameters<typeof runtimeProfile>[1];
  const group:Reader={admin:false,scope:'-20',space:'-20'},topic:Reader={...group,space:'-20/topic/42'};
  // services/hermes/test_scopes.py pins the same name for the same claims.
  assert.equal(runtimeProfile(topic,binding),'nocheh-2c2278b1906f1420408ca451');
  assert.equal(runtimeProfile(group,binding),runtimeProfile(topic,binding));
  assert.equal(defaultLogicalProfile(topic),defaultLogicalProfile(group));
  const others=[runtimeProfile({...topic,scope:'-30',space:'-30/topic/42'},binding),runtimeProfile(topic,{...binding,epoch:6}),
    runtimeProfile({admin:false,scope:null,space:'-20'},binding)];
  assert.equal(new Set([runtimeProfile(topic,binding),...others]).size,4,'another group, epoch or the owner has its own');
});
