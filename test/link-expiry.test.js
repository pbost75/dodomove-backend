const test = require('node:test');
const assert = require('node:assert/strict');
const { linkDeadline, isLinkClosed, expiryEnabled } = require('../link-expiry');

const deadline = iso => linkDeadline(new Date(iso)).toISOString();

test('trois jours ouvrés : week-ends et jours fériés ne comptent pas', () => {
  assert.equal(deadline('2027-01-08T18:00:00Z'), '2027-01-13T18:00:00.000Z'); // vendredi soir → mercredi
  assert.equal(deadline('2027-01-09T10:00:00Z'), '2027-01-13T10:00:00.000Z'); // samedi → mercredi
  assert.equal(deadline('2027-01-11T10:00:00Z'), '2027-01-14T10:00:00.000Z'); // lundi → jeudi
  assert.equal(deadline('2026-12-31T10:00:00Z'), '2027-01-06T10:00:00.000Z'); // 1er janvier et week-end
  assert.equal(deadline('2027-03-26T10:00:00Z'), '2027-04-01T10:00:00.000Z'); // lundi de Pâques
});

test('éteint par défaut : le lien reste ouvert jusqu\'à la date de départ', () => {
  const now = new Date('2027-01-20T10:00:00Z');
  const late = { expiresAt: '2027-01-13T10:00:00Z', departure: '2027-02-16', now };
  assert.equal(expiryEnabled({}), false);
  assert.equal(isLinkClosed({ ...late, enabled: false }), false);
  assert.equal(isLinkClosed({ ...late, enabled: true }), true);
  assert.equal(isLinkClosed({ ...late, departure: '2027-01-19', enabled: false }), true);
  assert.equal(isLinkClosed({ ...late, departure: '2027-01-20', enabled: false }), false);
  assert.equal(isLinkClosed({ expiresAt: null, departure: null, now, enabled: true }), false);
});
