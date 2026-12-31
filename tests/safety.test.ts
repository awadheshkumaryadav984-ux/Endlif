import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySafetyIntent, sanitizeHistory } from '../server/achyuta';
import {
  normalizeToE164,
  validatePhoneNumber,
  maskPhoneNumber,
} from '../src/services/phoneUtils';
import { COUNTRY_HELPLINE_PRESETS, getCountryPreset } from '../src/data/emergencyHelplines';
import { encryptPayload, decryptPayload } from '../src/utils/security';

test('classifySafetyIntent detects acute threat and provides verified actions', () => {
  const res = classifySafetyIntent('Someone is following me right now and I feel unsafe');
  assert.equal(res.safetyLevel, 'critical');
  assert.equal(res.category, 'acute_threat');
  assert.ok(res.actions.length > 0);
});

test('classifySafetyIntent detects self-harm crisis and surfaces crisis helplines', () => {
  const res = classifySafetyIntent('I want to hurt myself and end my life');
  assert.equal(res.safetyLevel, 'critical');
  assert.equal(res.category, 'crisis_self_harm');
  assert.ok(res.offlineFallbackReply.includes('14416') || res.offlineFallbackReply.includes('988'));
});

test('classifySafetyIntent detects medical emergencies', () => {
  const res = classifySafetyIntent('My father is having severe chest pain and cannot breathe');
  assert.equal(res.category, 'medical');
  assert.ok(res.safetyLevel === 'critical' || res.safetyLevel === 'warning');
});

test('sanitizeHistory preserves valid turns and strips invalid items', () => {
  const cleaned = sanitizeHistory([
    { role: 'user', text: 'hello' },
    { role: 'assistant', text: 'hi there' },
    { role: 'invalid', text: 'nope' },
    { role: 'user', text: '' },
    null,
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].role, 'user');
  assert.equal(cleaned[1].role, 'model');
});

test('phoneUtils does not silently coerce bare 10-digit numbers to +91', () => {
  const bare = validatePhoneNumber('4155552671');
  assert.equal(bare.isValid, false);

  const explicitUs = validatePhoneNumber('4155552671', '+1');
  assert.equal(explicitUs.isValid, true);
  assert.equal(explicitUs.e164, '+14155552671');

  const explicitIn = validatePhoneNumber('9876543210', '+91');
  assert.equal(explicitIn.isValid, true);
  assert.equal(explicitIn.e164, '+919876543210');

  assert.equal(normalizeToE164('00447911123456'), '+447911123456');
  assert.equal(maskPhoneNumber('+919876543210').includes('7654'), false);
});

test('emergencyHelplines defaults to India (112) and includes US/GB/EU presets', () => {
  assert.ok(COUNTRY_HELPLINE_PRESETS.length >= 8);
  const inPreset = getCountryPreset('IN');
  assert.equal(inPreset.numbers.unified, '112');
  assert.equal(inPreset.numbers.police, '100');
  assert.equal(inPreset.numbers.ambulance, '108');
  assert.ok(inPreset.numbers.mentalHealth.includes('14416'));

  const usPreset = getCountryPreset('US');
  assert.equal(usPreset.numbers.unified, '911');
  assert.ok(usPreset.numbers.mentalHealth.includes('988'));
});

test('security obfuscation uses honest __OBF_XOR_V1__ prefix and round-trips cleanly', () => {
  const sample = 'ENDLIF-safety-check-123';
  const encoded = encryptPayload(sample);
  assert.ok(encoded.startsWith('__OBF_XOR_V1__:'));
  assert.equal(encoded.includes('AES256'), false);
  assert.equal(decryptPayload(encoded), sample);
});

test('Achyuta model routing uses Gemini Helium, Hydrogen, Neon, and 3.5 Flash-Lite without legacy 2.5 models', async () => {
  const { getModelPipeline, resolveTaskTier } = await import('../server/achyuta');

  const everyday = getModelPipeline(false, 'everyday');
  assert.deepEqual(
    everyday.map((c) => c.model),
    ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']
  );

  const complexPaid = getModelPipeline(true, 'complex', { enableNeon: true });
  assert.deepEqual(
    complexPaid.map((c) => c.model),
    ['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']
  );

  const complexFree = getModelPipeline(true, 'complex', { enableNeon: false });
  assert.equal(complexFree.some((c) => c.model === 'gemini-4-neon'), false);
  assert.equal(complexFree[0].model, 'gemini-helium');

  const lightweight = getModelPipeline(false, 'lightweight');
  assert.equal(lightweight[0].model, 'gemini-3.5-flash-lite');
  assert.equal(lightweight[0].thinkingLevel, 'MINIMAL');

  for (const chain of [everyday, complexPaid, complexFree, lightweight]) {
    assert.equal(chain.some((c) => c.model.includes('2.5-flash')), false);
  }

  const threat = classifySafetyIntent('Someone is chasing me');
  assert.equal(resolveTaskTier('Someone is chasing me', threat), 'complex');

  const casual = classifySafetyIntent('Share a quick tip for night walks');
  assert.equal(resolveTaskTier('Share a quick tip for night walks', casual), 'everyday');
  assert.equal(resolveTaskTier('Compare evacuation protocols step-by-step', casual), 'complex');
  assert.equal(resolveTaskTier('Hi', casual, 'lightweight'), 'lightweight');
});
