const mongoose = require('mongoose');
const { createHash } = require('node:crypto');
const Event = require('../models/Event');
const Team = require('../models/Team');
const Judge = require('../models/Judge');
const Evaluation = require('../models/Evaluation');
const EvaluationConfiguration = require('../models/EvaluationConfiguration');
const ResultReport = require('../models/ResultReport');
const ResultReportDelivery = require('../models/ResultReportDelivery');
const EmailDelivery = require('../models/EmailDelivery');
const { sendResultReportEmail } = require('../services/emailService');
const { reportIsQualitative } = require('../services/resultReportContent');
const { buildReportEvidence, evidenceFingerprint } = require('./resultReportController');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_BULK_TEAMS = 100;
const MAX_CONCURRENT_REPORTS = 5;
const MAX_CONCURRENT_MEMBER_EMAILS = 5;
const SENDING_LOCK_MAX_AGE_MS = 15 * 60 * 1000;
const MAX_DELIVERY_HISTORY = 5000;
const MAX_EMAIL_DELIVERY_LOOKUPS = 25000;

function validId(value) { return mongoose.Types.ObjectId.isValid(value); }
function requestIdValid(value) { return typeof value === 'string' && /^[a-zA-Z0-9._:-]{8,100}$/.test(value); }
function emailOf(value) {
  const email = String(value || '').trim();
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : '';
}
function idString(value) { return String(value?._id || value || ''); }
function deliveryData(value) {
  const delivery = typeof value?.toObject === 'function' ? value.toObject() : value;
  if (!delivery) return null;
  return {
    deliveryId: idString(delivery._id),
    eventId: idString(delivery.event),
    teamId: idString(delivery.team),
    reportId: idString(delivery.report),
    requestId: delivery.requestId,
    status: delivery.status,
      members: (delivery.members || []).map((member) => ({
      memberIndex: member.memberIndex,
      memberName: member.memberName || 'Team member',
      status: member.status,
      reason: member.reason || '',
        trackingId: member.trackingId || '',
        providerMessageId: member.providerMessageId || '',
    })),
    createdAt: delivery.createdAt,
    completedAt: delivery.completedAt,
  };
}

function configureQuery(query, options = {}) {
  let configured = query;
  if (options.select && typeof configured?.select === 'function') configured = configured.select(options.select);
  if (options.sort && typeof configured?.sort === 'function') configured = configured.sort(options.sort);
  if (options.limit != null && typeof configured?.limit === 'function') configured = configured.limit(options.limit);
  if (options.lean && typeof configured?.lean === 'function') configured = configured.lean();
  return configured;
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index], index);
    }
  }));
  return results;
}

function createResultReportEmailController({
  EventModel = Event,
  TeamModel = Team,
  JudgeModel = Judge,
  EvaluationModel = Evaluation,
  ConfigModel = EvaluationConfiguration,
  ReportModel = ResultReport,
  DeliveryModel = ResultReportDelivery,
  EmailDeliveryModel = EmailDelivery,
  sendEmail = sendResultReportEmail,
  isValidId = validId,
} = {}) {
  async function getEligibility(eventId, teamId) {
    if (!isValidId(eventId) || !isValidId(teamId)) return { error: 'A valid eventId and teamId are required.', status: 400 };
    const loaded = await getEligibilityBatch(eventId, [teamId]);
    return loaded.get(String(teamId)) || { error: 'Team not found for this event.', status: 404 };
  }

  async function getEligibilityBatch(eventId, teamIds, existingEvent = null) {
    const event = existingEvent || await EventModel.findById(eventId).lean();
    if (!event) return new Map(teamIds.map((teamId) => [String(teamId), { error: 'Event not found.', status: 404 }]));
    const uniqueTeamIds = [...new Set(teamIds.map(String).filter((teamId) => isValidId(teamId)))];
    const [teams, judges, evaluationRows, config, reports] = await Promise.all([
      TeamModel.find({ _id: { $in: uniqueTeamIds }, eventId }).lean(),
      JudgeModel.find({ eventId }).lean(),
      EvaluationModel.find({ eventId, teamId: { $in: uniqueTeamIds } }).lean(),
      ConfigModel.findOne({ eventId: String(eventId) }).lean(),
      ReportModel.find({ event: event._id, team: { $in: uniqueTeamIds } }).lean(),
    ]);
    const evaluations = evaluationRows.map((evaluation) => ({
      ...evaluation,
      scores: evaluation.scores instanceof Map ? Object.fromEntries(evaluation.scores) : evaluation.scores,
      textAnswers: evaluation.textAnswers instanceof Map ? Object.fromEntries(evaluation.textAnswers) : evaluation.textAnswers,
      flags: evaluation.flags instanceof Map ? Object.fromEntries(evaluation.flags) : evaluation.flags,
    }));
    const { buildEventResults } = await import('../../shared/resultsUtils.mjs');
    const results = buildEventResults({ eventId, teams, judges, evaluations, config });
    const teamsById = new Map(teams.map((team) => [String(team._id), team]));
    const resultsByTeamId = new Map(results.teams.map((teamResult) => [String(teamResult.team._id), teamResult]));
    const reportsByTeamId = new Map(reports.map((report) => [String(report.team), report]));
    const eligibilityById = new Map();
    uniqueTeamIds.forEach((teamId) => {
      const team = teamsById.get(teamId);
      if (!team) {
        eligibilityById.set(teamId, { error: 'Team not found for this event.', status: 404 });
        return;
      }
      const teamResult = resultsByTeamId.get(teamId);
      if (!teamResult || teamResult.status !== 'Completed' || teamResult.assignedCount < 1
          || teamResult.submittedCount !== teamResult.assignedCount) {
        eligibilityById.set(teamId, { error: 'A result report can only be sent after all assigned judges complete their evaluations.', status: 409 });
        return;
      }
      const report = reportsByTeamId.get(teamId);
      if (!report) {
        eligibilityById.set(teamId, { error: 'Generate and save this team’s result report before sending it.', status: 404 });
        return;
      }
      if (!reportIsQualitative(report.report)) {
        eligibilityById.set(teamId, { error: 'This saved report is invalid and cannot be emailed. Regenerate it first.', status: 409 });
        return;
      }
      if (!report.evidenceHash) {
        eligibilityById.set(teamId, { error: 'This saved report is stale. Regenerate it before sending.', status: 409 });
        return;
      }
      const currentEvidence = buildReportEvidence({ event, team, config, judgeRows: teamResult.judgeRows });
      if (report.evidenceHash !== evidenceFingerprint(currentEvidence)) {
        eligibilityById.set(teamId, { error: 'This saved report is stale. Regenerate it before sending.', status: 409 });
        return;
      }
      eligibilityById.set(teamId, { event, team, report });
    });
    return eligibilityById;
  }

  async function priorRequest(eventId, teamId, requestId) {
    const previous = await DeliveryModel.findOne({ event: eventId, team: teamId, requestId }).lean();
    if (previous) return { success: true, data: deliveryData(previous), replayed: true };
    return null;
  }

  async function activeRequest(eventId, teamId) {
    return DeliveryModel.findOne({ event: eventId, team: teamId, status: 'Sending' }).lean();
  }

  async function sendOne(eventId, teamId, requestId, preloaded = null) {
    const loaded = preloaded || await getEligibility(eventId, teamId);
    if (loaded.error) return { teamId: String(teamId), success: false, status: 'Failed', error: loaded.error };

    let delivery;
    const active = await activeRequest(loaded.event._id, loaded.team._id);
    if (active) {
      const age = Date.now() - new Date(active.createdAt || 0).getTime();
      if (Number.isFinite(age) && age >= SENDING_LOCK_MAX_AGE_MS) {
        await DeliveryModel.findOneAndUpdate(
          { _id: active._id, status: 'Sending' },
          { $set: { status: 'Failed', completedAt: new Date(), members: active.members || [] } },
          { returnDocument: 'after', runValidators: true },
        ).lean();
      } else {
        return { success: true, teamId: String(teamId), status: 'Sending', data: deliveryData(active), replayed: true };
      }
    }
    try {
      delivery = await DeliveryModel.create({
        event: loaded.event._id,
        team: loaded.team._id,
        report: loaded.report._id,
        requestId,
        status: 'Sending',
        members: [],
      });
    } catch (error) {
      if (error?.code === 11000) {
        const replay = await priorRequest(loaded.event._id, loaded.team._id, requestId);
        if (replay) return { ...replay, teamId: String(teamId), status: replay.data.status };
        const inProgress = await activeRequest(loaded.event._id, loaded.team._id);
        if (inProgress) return { success: true, teamId: String(teamId), status: 'Sending', data: deliveryData(inProgress), replayed: true };
      }
      throw error;
    }

    const members = Array.isArray(loaded.team.members) ? loaded.team.members : [];
    const results = await mapWithConcurrency(members, MAX_CONCURRENT_MEMBER_EMAILS, async (member, memberIndex) => {
      const memberName = String(member?.name || 'Team member').trim().slice(0, 200) || 'Team member';
      const email = emailOf(member?.email);
      if (!email) {
        return { memberIndex, memberName, status: 'Failed', reason: 'This team member does not have a valid email address.' };
      }
      try {
        const outcome = await sendEmail({
          recipientEmail: email,
          recipientName: memberName,
          teamName: loaded.team.teamName,
          eventName: loaded.event.name,
          report: loaded.report.report,
          eventId: loaded.event._id,
          contextId: loaded.team._id,
          referenceId: loaded.report._id,
        });
        return {
          memberIndex, memberName,
          status: outcome?.accepted ? 'Accepted' : ['unknown', 'suppressed'].includes(outcome?.status) ? (outcome.status === 'unknown' ? 'Unknown' : 'Suppressed') : 'Failed',
          trackingId: outcome?.trackingId || '', providerMessageId: outcome?.messageId || '',
          reason: outcome?.accepted ? '' : (outcome?.message || 'Email submission failed.'),
        };
      } catch {
        return { memberIndex, memberName, status: 'Unknown', reason: 'The provider response was not received; acceptance is unknown.' };
      }
    });
    if (members.length === 0) {
      results.push({ memberIndex: 0, memberName: 'Team member', status: 'Failed', reason: 'No team members are registered for this team.' });
    }

    const acceptedCount = results.filter((member) => member.status === 'Accepted').length;
    const unknownCount = results.filter((member) => member.status === 'Unknown').length;
    const status = acceptedCount === results.length ? 'Accepted'
      : acceptedCount > 0 ? 'Partially Accepted'
        : unknownCount > 0 ? 'Unknown' : 'Failed';
    const completedAt = new Date();
    const saved = await DeliveryModel.findOneAndUpdate(
      { _id: delivery._id, status: 'Sending' },
      { $set: { status, members: results, completedAt } },
      { returnDocument: 'after', runValidators: true },
    ).lean();
    return { success: true, teamId: String(teamId), status, data: deliveryData(saved || { ...delivery, status, members: results, completedAt }) };
  }

  async function sendReport(req, res) {
    try {
      const { eventId, teamId } = req.params;
      const { requestId } = req.body || {};
      if (!isValidId(eventId) || !isValidId(teamId)) return res.status(400).json({ success: false, error: 'A valid eventId and teamId are required.' });
      if (!requestIdValid(requestId)) return res.status(400).json({ success: false, error: 'A unique requestId is required for safe email delivery.' });
      const result = await sendOne(eventId, teamId, requestId);
      if (!result.success) return res.status(loadedErrorStatus(result.error)).json(result);
      return res.status(200).json(result);
    } catch (error) {
      console.error('Failed to send result report email:', error.message);
      return res.status(500).json({ success: false, error: 'Failed to process this report delivery. Please try again.' });
    }
  }

  async function sendReportsBulk(req, res) {
    try {
      const { eventId } = req.params;
      const { teamIds, requestId } = req.body || {};
      if (!isValidId(eventId)) return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
      if (!requestIdValid(requestId)) return res.status(400).json({ success: false, error: 'A unique requestId is required for safe email delivery.' });
      if (!Array.isArray(teamIds) || teamIds.length === 0 || teamIds.length > MAX_BULK_TEAMS) {
        return res.status(400).json({ success: false, error: `Select between one and ${MAX_BULK_TEAMS} teams.` });
      }
      const event = await EventModel.findById(eventId).lean();
      if (!event) return res.status(404).json({ success: false, error: 'Event not found.' });
      const selected = [...new Set(teamIds.map(String))];
      let eligibleById;
      try {
        eligibleById = await getEligibilityBatch(eventId, selected, event);
      } catch (error) {
        console.error('Failed to validate selected team result reports:', error.message);
        return res.status(500).json({ success: false, error: 'Unable to validate the selected report deliveries.' });
      }
      const results = selected.map((teamId) => {
        if (!isValidId(teamId)) return { teamId, success: false, status: 'Failed', error: 'Invalid team selection.' };
        const loaded = eligibleById.get(teamId);
        if (loaded?.error) return { teamId, success: false, status: 'Failed', error: loaded.error };
        return { teamId, success: true, status: 'Sending' };
      });
      const pending = selected.flatMap((teamId) => {
        const loaded = eligibleById.get(teamId);
        return isValidId(teamId) && loaded && !loaded.error ? [{ teamId, loaded }] : [];
      });
      setImmediate(() => {
        mapWithConcurrency(pending, MAX_CONCURRENT_REPORTS, async ({ teamId, loaded }) => {
          const teamRequestId = createHash('sha256').update(`${requestId}:${teamId}`).digest('hex');
          try {
            return await sendOne(eventId, teamId, teamRequestId, loaded);
          } catch (error) {
            console.error('Failed to send a selected team result report:', error.message);
            return null;
          }
        }).catch((error) => {
          console.error('Bulk result report delivery processing failed:', error.message);
        });
      });
      return res.status(202).json({ success: true, data: results, message: 'Report deliveries accepted for processing.' });
    } catch (error) {
      console.error('Failed to process result report email selection:', error.message);
      return res.status(500).json({ success: false, error: 'Failed to process the selected report deliveries.' });
    }
  }

  async function listDeliveryStatusByEvent(req, res) {
    try {
      const { eventId } = req.params;
      if (!isValidId(eventId)) return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
      const event = await EventModel.findById(eventId).select('_id').lean();
      if (!event) return res.status(404).json({ success: false, error: 'Event not found.' });
      await DeliveryModel.updateMany(
        { event: event._id, status: 'Sending', createdAt: { $lt: new Date(Date.now() - SENDING_LOCK_MAX_AGE_MS) } },
        { $set: { status: 'Unknown', completedAt: new Date() } },
      );
      const deliveryPage = await configureQuery(DeliveryModel.find({ event: event._id }), {
        sort: { createdAt: -1, _id: -1 },
        limit: MAX_DELIVERY_HISTORY + 1,
        lean: true,
      });
      const hasMore = deliveryPage.length > MAX_DELIVERY_HISTORY;
      const records = hasMore ? deliveryPage.slice(0, MAX_DELIVERY_HISTORY) : deliveryPage;
      const teamIds = [...new Set(records.map((record) => String(record.team)))];
      const reportIds = [...new Set(records.map((record) => String(record.report)))];
      const [teams, emailRows] = await Promise.all([
        teamIds.length
          ? configureQuery(TeamModel.find({ _id: { $in: teamIds }, eventId: event._id }), {
            select: '_id members',
            lean: true,
          })
          : [],
        reportIds.length
          ? configureQuery(EmailDeliveryModel.find({
            eventId: event._id, category: 'result_report', referenceId: { $in: reportIds },
          }), {
            select: '+recipientEmail',
            sort: { createdAt: -1 },
            limit: MAX_EMAIL_DELIVERY_LOOKUPS,
            lean: true,
          })
          : [],
      ]);
      const teamsById = new Map(teams.map((team) => [String(team._id), team]));
      const latest = new Map();
      records.forEach((record) => { if (!latest.has(String(record.team))) latest.set(String(record.team), deliveryData(record)); });
      const latestByRecipient = new Map();
      emailRows.forEach((row) => {
        const key = `${row.referenceId}:${String(row.recipientEmail || '').toLowerCase()}`;
        if (!latestByRecipient.has(key)) latestByRecipient.set(key, row);
      });
      const statusByProvider = {
        accepted: 'Accepted', sent: 'Sent', delivered: 'Delivered', soft_bounced: 'Bounced', hard_bounced: 'Bounced', bounced: 'Bounced',
        deferred: 'Deferred', failed: 'Failed', blocked: 'Suppressed', spam: 'Suppressed', invalid: 'Suppressed', unsubscribed: 'Suppressed', unknown: 'Unknown', sending: 'Sending',
      };
      for (const [teamId, delivery] of latest) {
        const team = teamsById.get(teamId);
        if (!team) continue;
        const members = delivery.members.map((member) => {
          const email = emailOf(team.members?.[member.memberIndex]?.email);
          const row = email && latestByRecipient.get(`${delivery.reportId}:${email.toLowerCase()}`);
          return row ? {
            ...member, status: statusByProvider[row.status] || 'Unknown', reason: row.reason || '',
            trackingId: row.trackingId || member.trackingId, providerMessageId: row.providerMessageId || member.providerMessageId,
          } : member;
        });
        const states = members.map((member) => member.status);
        const resolved = !states.length ? delivery.status
          : states.every((status) => status === 'Delivered') ? 'Delivered'
          : states.some((status) => ['Bounced', 'Failed', 'Suppressed'].includes(status)) ? (states.some((status) => status === 'Delivered') ? 'Partially Bounced' : 'Bounced')
            : states.some((status) => status === 'Unknown' || status === 'Sending') ? 'Unknown'
              : states.every((status) => status === 'Sent' || status === 'Delivered') ? 'Sent'
                : states.some((status) => status === 'Delivered') ? 'Partially Delivered' : 'Accepted';
        latest.set(teamId, { ...delivery, status: resolved, members });
      }
      return res.status(200).json({
        success: true,
        data: Object.fromEntries(latest),
        pagination: { limit: MAX_DELIVERY_HISTORY, hasMore },
      });
    } catch (error) {
      console.error('Failed to retrieve result report delivery status:', error.message);
      return res.status(500).json({ success: false, error: 'Failed to retrieve report delivery status.' });
    }
  }

  return { sendReport, sendReportsBulk, listDeliveryStatusByEvent };
}

function loadedErrorStatus(error) {
  if (/not found|belongs to this event|report before sending/i.test(error || '')) return 404;
  if (/complete their evaluations|invalid and cannot be emailed|report is stale/i.test(error || '')) return 409;
  return 422;
}

const controller = createResultReportEmailController();
module.exports = { ...controller, createResultReportEmailController, emailOf, requestIdValid, deliveryData, configureQuery };
