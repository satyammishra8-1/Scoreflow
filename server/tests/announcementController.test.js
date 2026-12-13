const test = require('node:test');
const assert = require('node:assert/strict');

const eventId = '64b000000000000000000001';
const otherEventId = '64b000000000000000000002';
const judgeOne = { _id: '64b000000000000000000011', eventId, name: 'Judge One', email: 'judge@example.test' };
const judgeTwo = { _id: '64b000000000000000000012', eventId, name: 'Judge Two', email: ' judge@example.test ' };
const outsideJudge = { _id: '64b000000000000000000013', eventId: otherEventId, name: 'Outside', email: 'outside@example.test' };
const teamOne = { _id: '64b000000000000000000021', eventId, teamNumber: '12', teamName: 'NovaTech', members: [{ email: 'one@example.test' }, { email: 'shared@example.test' }] };
const teamTwo = { _id: '64b000000000000000000022', eventId, teamNumber: '13', teamName: 'Orbit', members: [{ email: 'shared@example.test' }, { email: 'two@example.test' }] };
const outsideTeam = { _id: '64b000000000000000000023', eventId: otherEventId, teamNumber: '1', teamName: 'Outside', members: [{ email: 'outside@example.test' }] };

const Event = require('../models/Event');
const Judge = require('../models/Judge');
const Team = require('../models/Team');
const Announcement = require('../models/Announcement');
const EmailDelivery = require('../models/EmailDelivery');
const emailService = require('../services/emailService');

let judges = [judgeOne, judgeTwo, outsideJudge];
let teams = [teamOne, teamTwo, outsideTeam];
let sentEmails = [];
let saved = [];
let history = [];
let forceEmailFailure = false;

Event.findById = (id) => ({
  select() { return this; },
  lean: async () => String(id) === eventId ? { _id: eventId, name: 'Demo Event' } : null,
});
function queryRows(rows, query) {
  return {
    select() { return this; },
    limit() { return this; },
    lean: async () => rows.filter((item) => String(item.eventId) === String(query.eventId)
      && (!query._id || query._id.$in.map(String).includes(String(item._id)))),
  };
}
Judge.find = (query) => queryRows(judges, query);
Team.find = (query) => queryRows(teams, query);
Announcement.create = async (record) => {
  if (saved.some((item) => String(item.eventId) === String(record.eventId) && item.requestId === record.requestId)) {
    const error = new Error('duplicate key'); error.code = 11000; throw error;
  }
  const value = { ...record, _id: `saved-${saved.length + 1}`, createdAt: new Date(), toObject() { return { ...this }; } };
  saved.push(value);
  return value;
};
Announcement.findOne = (query) => ({ lean: async () => saved.find((item) => String(item.eventId) === String(query.eventId) && item.requestId === query.requestId) || null });
Announcement.findOneAndUpdate = (query, update) => ({ lean: async () => {
  const item = saved.find((record) => String(record._id) === String(query._id));
  if (item) Object.assign(item, update.$set);
  return item || null;
} });
Announcement.find = (query) => ({
  select() { return this; },
  sort() { return this; },
  skip(value) { this.offset = value; return this; },
  limit(value) { this.pageSize = value; return this; },
  lean: async () => {
    const records = [...saved, ...history].filter((item) => (
      String(item.eventId) === String(query.eventId)
      && (!query.status || item.status === query.status)
      && (!query.createdAt?.$lt || item.createdAt && new Date(item.createdAt) < query.createdAt.$lt)
    ));
    const offset = this.offset || 0;
    return records.slice(offset, this.pageSize == null ? undefined : offset + this.pageSize);
  },
});
Announcement.updateOne = async (query, update) => {
  const record = [...saved, ...history].find((item) => (
    String(item._id) === String(query._id)
    && (!query.status || item.status === query.status)
  ));
  if (record) Object.assign(record, update.$set);
  return { modifiedCount: record ? 1 : 0 };
};
EmailDelivery.find = () => ({ sort() { return this; }, lean: async () => [] });
emailService.sendAnnouncementEmail = async ({ recipientEmail }) => {
  sentEmails.push(recipientEmail);
  return forceEmailFailure ? { accepted: false, status: 'failed', message: 'Mock Brevo rejection.' } : { accepted: true, status: 'accepted', trackingId: `track-${recipientEmail}` };
};
const controller = require('../controllers/announcementController');

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}
async function post(body) {
  const res = response();
  await controller.createAnnouncement({ params: { eventId }, body: { requestId: 'announcement-request-1', ...body } }, res);
  if (res.statusCode === 202) await new Promise((resolve) => setImmediate(resolve));
  return res;
}
function reset() { sentEmails = []; saved = []; history = []; forceEmailFailure = false; }

test('announcement controller validates recipient resolution, isolation, delivery, and history', async (t) => {
  await t.test('all judges sends once per unique saved email', async () => {
    reset();
    const res = await post({ audienceType: 'judges', recipientMode: 'all', subject: ' Hello ', message: ' Update ' });
    assert.equal(res.statusCode, 202);
    assert.deepEqual(sentEmails, ['judge@example.test']);
    assert.equal(res.body.data.status, 'sending');
    assert.equal(saved[0].status, 'accepted');
    assert.equal(saved[0].acceptedCount, 1);
    assert.equal(res.body.data.recipientCount, 1);
  });
  await t.test('specific judges sends only selected event judges', async () => {
    reset();
    const res = await post({ audienceType: 'judges', recipientMode: 'specific', recipientIds: [judgeOne._id], subject: 'Update', message: 'Hi' });
    assert.equal(res.statusCode, 202);
    assert.deepEqual(sentEmails, ['judge@example.test']);
  });
  await t.test('all teams expands members and deduplicates shared email addresses', async () => {
    reset();
    const res = await post({ audienceType: 'teams', recipientMode: 'all', subject: 'Update', message: 'Hi' });
    assert.equal(res.statusCode, 202);
    assert.deepEqual(sentEmails.sort(), ['one@example.test', 'shared@example.test', 'two@example.test']);
  });
  await t.test('specific teams expands every selected team member', async () => {
    reset();
    const res = await post({ audienceType: 'teams', recipientMode: 'specific', recipientIds: [teamOne._id], subject: 'Update', message: 'Hi' });
    assert.equal(res.statusCode, 202);
    assert.deepEqual(sentEmails.sort(), ['one@example.test', 'shared@example.test']);
  });
  await t.test('cross-event judge IDs are rejected', async () => {
    reset();
    const res = await post({ audienceType: 'judges', recipientMode: 'specific', recipientIds: [outsideJudge._id], subject: 'Update', message: 'Hi' });
    assert.equal(res.statusCode, 400);
    assert.equal(sentEmails.length, 0);
  });
  await t.test('cross-event team IDs are rejected', async () => {
    reset();
    const res = await post({ audienceType: 'teams', recipientMode: 'specific', recipientIds: [outsideTeam._id], subject: 'Update', message: 'Hi' });
    assert.equal(res.statusCode, 400);
    assert.equal(sentEmails.length, 0);
  });
  await t.test('empty recipient selection and no resolved addresses are rejected', async () => {
    reset();
    const emptySpecific = await post({ audienceType: 'judges', recipientMode: 'specific', recipientIds: [], subject: 'Update', message: 'Hi' });
    assert.equal(emptySpecific.statusCode, 400);
    const previous = teams;
    teams = [{ _id: teamOne._id, eventId, members: [{ email: '' }] }];
    const noEmail = await post({ audienceType: 'teams', recipientMode: 'all', subject: 'Update', message: 'Hi' });
    teams = previous;
    assert.equal(noEmail.statusCode, 400);
  });
  await t.test('missing subject and message are rejected', async () => {
    reset();
    assert.equal((await post({ audienceType: 'judges', recipientMode: 'all', message: 'Hi' })).statusCode, 400);
    assert.equal((await post({ audienceType: 'judges', recipientMode: 'all', subject: 'Update' })).statusCode, 400);
  });
  await t.test('GET history filters by requested event and removes stored addresses', async () => {
    const res = response();
    history = [
      { eventId, subject: 'Current', resolvedRecipients: ['private@example.test'], sentCount: 1, failedCount: 0 },
      { eventId: otherEventId, subject: 'Other', resolvedRecipients: ['other@example.test'], sentCount: 1, failedCount: 0 },
    ];
    await controller.listAnnouncementsByEvent({ params: { eventId } }, res);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].subject, 'Current');
    assert.equal(res.body.data[0].recipientCount, 1);
    assert.equal('resolvedRecipients' in res.body.data[0], false);
  });
  await t.test('Brevo failures are recorded honestly', async () => {
    reset(); forceEmailFailure = true;
    const res = await post({ audienceType: 'judges', recipientMode: 'specific', recipientIds: [judgeOne._id], subject: 'Update', message: 'Hi' });
    assert.equal(res.statusCode, 202);
    assert.equal(res.body.data.status, 'sending');
    assert.equal(saved[0].status, 'failed');
    assert.equal(saved[0].acceptedCount, 0);
    assert.equal(saved[0].failedCount, 1);
    assert.match(saved[0].deliveryResults[0].reason, /Mock Brevo rejection/);
  });
  await t.test('the same request ID cannot submit a bulk announcement twice', async () => {
    reset();
    const body = { audienceType: 'judges', recipientMode: 'all', subject: 'Update', message: 'Hi' };
    const first = await post(body);
    const replay = await post(body);
    assert.equal(first.statusCode, 202);
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.body.replayed, true);
    assert.equal(sentEmails.length, 1);
  });
});
