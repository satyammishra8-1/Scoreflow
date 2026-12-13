const mongoose = require('mongoose');
const Event = require('../models/Event');
const Judge = require('../models/Judge');
const Team = require('../models/Team');
const Announcement = require('../models/Announcement');
const EmailDelivery = require('../models/EmailDelivery');
const { sendAnnouncementEmail } = require('../services/emailService');

const MAX_RECIPIENTS = 500;
const MAX_CONCURRENT_DELIVERIES = 10;
const STALE_SENDING_AGE_MS = 15 * 60 * 1000;
const MAX_STALE_ANNOUNCEMENTS_PER_CHECK = 200;
const DEFAULT_ANNOUNCEMENT_PAGE_SIZE = 50;
const MAX_ANNOUNCEMENT_PAGE_SIZE = 100;
const MAX_ANNOUNCEMENT_EMAIL_LOOKUPS = 25000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validId(id) { return mongoose.Types.ObjectId.isValid(id); }
function emailOf(value) {
  const email = String(value || '').trim().toLowerCase();
  return EMAIL_PATTERN.test(email) && email.length <= 254 ? email : '';
}
function summary(record, includeDeliveryResults = false) {
  const value = typeof record.toObject === 'function' ? record.toObject() : record;
  const { resolvedRecipients, recipientIds, deliveryResults, ...safe } = value;
  return {
    ...safe,
    ...(includeDeliveryResults && Array.isArray(deliveryResults) ? { deliveryResults } : {}),
    recipientCount: Array.isArray(resolvedRecipients) ? resolvedRecipients.length : (safe.sentCount || 0) + (safe.acceptedCount || 0) + (safe.failedCount || 0),
  };
}
function respond(res, status, error) { return res.status(status).json({ success: false, error }); }

function boundedPage(query = {}) {
  const parsedLimit = Number.parseInt(query.limit, 10);
  const parsedOffset = Number.parseInt(query.offset, 10);
  return {
    limit: Number.isFinite(parsedLimit)
      ? Math.min(Math.max(parsedLimit, 1), MAX_ANNOUNCEMENT_PAGE_SIZE)
      : DEFAULT_ANNOUNCEMENT_PAGE_SIZE,
    offset: Number.isFinite(parsedOffset) ? Math.min(Math.max(parsedOffset, 0), 100000) : 0,
  };
}

function configureQuery(query, options = {}) {
  let configured = query;
  if (options.select && typeof configured?.select === 'function') configured = configured.select(options.select);
  if (options.sort && typeof configured?.sort === 'function') configured = configured.sort(options.sort);
  if (options.skip != null && typeof configured?.skip === 'function') configured = configured.skip(options.skip);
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

function createAnnouncementController({ AnnouncementModel = Announcement, EmailDeliveryModel = EmailDelivery, sendEmail = sendAnnouncementEmail } = {}) {
  async function processAnnouncement(announcement, eventName, eventId, recipients) {
    const deliveryResults = await mapWithConcurrency(recipients, MAX_CONCURRENT_DELIVERIES, async (recipientEmail) => {
      let result;
      try {
        result = await sendEmail({ recipientEmail, subject: announcement.subject, message: announcement.message, eventName, eventId });
      } catch {
        result = { accepted: false, status: 'unknown', message: 'The provider response was not received; acceptance is unknown.' };
      }
      return {
        recipientEmail,
        status: result?.accepted ? 'accepted' : result?.status === 'unknown' ? 'unknown' : result?.status === 'suppressed' ? 'suppressed' : 'failed',
        trackingId: result?.trackingId || '',
        providerMessageId: result?.messageId || '',
        reason: result?.accepted ? '' : (result?.message || 'Email submission failed.'),
      };
    });
    const acceptedCount = deliveryResults.filter((result) => result.status === 'accepted').length;
    const failedCount = deliveryResults.length - acceptedCount;
    const status = acceptedCount === 0 ? 'failed' : failedCount === 0 ? 'accepted' : 'partial_accepted';
    await AnnouncementModel.findOneAndUpdate(
      { _id: announcement._id, status: 'sending' },
      { $set: { acceptedCount, deliveredCount: 0, failedCount, deliveryResults, status } },
      { returnDocument: 'after', runValidators: true },
    ).lean();
  }

  async function expireStaleAnnouncements(eventId) {
    const stale = await configureQuery(AnnouncementModel.find({
      eventId, status: 'sending', createdAt: { $lt: new Date(Date.now() - STALE_SENDING_AGE_MS) },
    }), { select: '_id deliveryResults', limit: MAX_STALE_ANNOUNCEMENTS_PER_CHECK, lean: true });
    await mapWithConcurrency(stale, MAX_CONCURRENT_DELIVERIES, async (record) => {
      const deliveryResults = (record.deliveryResults || []).map((result) => result.status === 'sending'
        ? { ...result, status: 'unknown', reason: 'Delivery processing stopped before the provider outcome was recorded.' }
        : result);
      const acceptedCount = deliveryResults.filter((result) => ['accepted', 'sent', 'delivered'].includes(result.status)).length;
      const failedCount = deliveryResults.length - acceptedCount;
      const status = acceptedCount ? (failedCount ? 'partial_accepted' : 'accepted') : 'failed';
      await AnnouncementModel.updateOne(
        { _id: record._id, status: 'sending' },
        { $set: { acceptedCount, failedCount, deliveryResults, status } },
      );
    });
  }

  async function createAnnouncement(req, res) {
  try {
    const { eventId } = req.params;
    if (!validId(eventId)) return respond(res, 400, 'A valid eventId is required.');
    const event = await Event.findById(eventId).lean();
    if (!event) return respond(res, 404, 'Event not found.');

    const body = req.body || {};
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    if (!/^[a-zA-Z0-9._:-]{8,100}$/.test(requestId)) return respond(res, 400, 'A unique requestId is required for safe announcement delivery.');
    const audienceType = body.audienceType;
    const recipientMode = body.recipientMode;
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!['judges', 'teams'].includes(audienceType)) return respond(res, 400, 'Choose judges or teams as the audience.');
    if (!['all', 'specific'].includes(recipientMode)) return respond(res, 400, 'Choose all recipients or specific recipients.');
    if (!subject || subject.length > 200) return respond(res, 400, 'Subject is required and must be at most 200 characters.');
    if (!message || message.length > 10000) return respond(res, 400, 'Message is required and must be at most 10000 characters.');

    let selectedIds = [];
    if (recipientMode === 'specific') {
      if (!Array.isArray(body.recipientIds) || body.recipientIds.length === 0) return respond(res, 400, 'Select at least one recipient.');
      selectedIds = [...new Set(body.recipientIds.map((id) => String(id).trim()))];
      if (selectedIds.some((id) => !validId(id))) return respond(res, 400, 'One or more recipient IDs are invalid.');
      if (selectedIds.length > MAX_RECIPIENTS) return respond(res, 400, `Select no more than ${MAX_RECIPIENTS} recipients.`);
    }

    const Model = audienceType === 'judges' ? Judge : Team;
    const query = { eventId };
    if (recipientMode === 'specific') query._id = { $in: selectedIds };
    const recipients = await configureQuery(Model.find(query), {
      select: audienceType === 'judges' ? '_id eventId email' : '_id eventId members',
      limit: MAX_RECIPIENTS + 1,
      lean: true,
    });
    if (recipients.length > MAX_RECIPIENTS) {
      return respond(res, 413, `This selection exceeds the ${MAX_RECIPIENTS} recipient limit. Select a smaller audience.`);
    }
    if (recipientMode === 'specific' && recipients.length !== selectedIds.length) {
      return respond(res, 400, `One or more selected ${audienceType} do not belong to this event.`);
    }

    const emails = audienceType === 'judges'
      ? recipients.map((judge) => emailOf(judge.email))
      : recipients.flatMap((team) => (Array.isArray(team.members) ? team.members : []).map((member) => emailOf(member.email)));
    const resolvedRecipients = [...new Set(emails.filter(Boolean))];
    if (!resolvedRecipients.length) return respond(res, 400, 'No valid recipient email addresses were found for this selection.');
    if (resolvedRecipients.length > MAX_RECIPIENTS) return respond(res, 400, `This announcement resolves to more than ${MAX_RECIPIENTS} email addresses.`);

    let announcement;
    try {
      announcement = await AnnouncementModel.create({
        eventId, requestId, audienceType, recipientMode,
        recipientIds: recipientMode === 'specific' ? selectedIds : [],
        subject, message, resolvedRecipients, sentCount: 0, acceptedCount: 0, deliveredCount: 0,
        failedCount: 0, deliveryResults: resolvedRecipients.map((recipientEmail) => ({ recipientEmail, status: 'sending' })),
        status: 'sending', sentAt: new Date(),
      });
    } catch (error) {
      if (error?.code === 11000) {
        const previous = await AnnouncementModel.findOne({ eventId, requestId }).lean();
        if (previous) return res.status(200).json({ success: true, replayed: true, data: summary(previous, true), deliveryMessage: 'This announcement request was already processed or is still running.' });
      }
      throw error;
    }

    setImmediate(() => {
      processAnnouncement(announcement, event.name, eventId, resolvedRecipients).catch(async (error) => {
        console.error('Announcement delivery processing failed:', error.message);
        const deliveryResults = resolvedRecipients.map((recipientEmail) => ({
          recipientEmail, status: 'unknown',
          reason: 'Delivery processing stopped before the provider outcome was recorded.',
        }));
        try {
          await AnnouncementModel.updateOne(
            { _id: announcement._id, status: 'sending' },
            { $set: { status: 'failed', failedCount: resolvedRecipients.length, deliveryResults } },
          );
        } catch (updateError) {
          console.error('Failed to finalize interrupted announcement delivery:', updateError.message);
        }
      });
    });
    return res.status(202).json({
      success: true,
      data: summary(announcement, true),
      deliveryMessage: 'Announcement accepted for processing. Delivery status will update as results arrive.',
    });
  } catch (error) {
    console.error('Failed to create announcement:', error.message);
    return respond(res, 500, 'Failed to process this announcement. Please try again.');
  }
  }

  async function listAnnouncementsByEvent(req, res) {
    try {
      const { eventId } = req.params;
      if (!validId(eventId)) return respond(res, 400, 'A valid eventId is required.');
      const event = await Event.findById(eventId).select('_id').lean();
      if (!event) return respond(res, 404, 'Event not found.');
      await expireStaleAnnouncements(eventId);
      const { limit, offset } = boundedPage(req.query);
      const page = await configureQuery(AnnouncementModel.find({ eventId }), {
        select: '+resolvedRecipients',
        sort: { createdAt: -1, _id: -1 },
        skip: offset,
        limit: limit + 1,
        lean: true,
      });
      const hasMore = page.length > limit;
      const records = hasMore ? page.slice(0, limit) : page;
      const trackingIds = [...new Set(records.flatMap((record) => (
        record.deliveryResults || []
      )).map((result) => result.trackingId).filter(Boolean))];
      const emailRows = trackingIds.length
        ? await configureQuery(EmailDeliveryModel.find({
          eventId, category: 'announcement', trackingId: { $in: trackingIds },
        }), { sort: { createdAt: -1 }, limit: MAX_ANNOUNCEMENT_EMAIL_LOOKUPS, lean: true })
        : [];
      const latest = new Map();
      emailRows.forEach((row) => { if (!latest.has(row.trackingId)) latest.set(row.trackingId, row); });
      const data = records.map((record) => {
        const deliveryResults = (record.deliveryResults || []).map((result) => {
          const tracked = latest.get(result.trackingId);
          return tracked ? { ...result, status: tracked.status, reason: tracked.reason || '' } : result;
        });
        const acceptedCount = deliveryResults.filter((result) => ['accepted', 'sent', 'delivered'].includes(result.status)).length;
        const deliveredCount = deliveryResults.filter((result) => result.status === 'delivered').length;
        const failedCount = deliveryResults.filter((result) => ['failed', 'hard_bounced', 'soft_bounced', 'bounced', 'blocked', 'spam', 'invalid', 'unsubscribed', 'suppressed'].includes(result.status)).length;
        const unknownCount = deliveryResults.filter((result) => ['unknown', 'sending', 'deferred'].includes(result.status)).length;
        const status = deliveredCount === deliveryResults.length && deliveryResults.length ? 'sent'
          : failedCount ? (acceptedCount ? 'partial' : 'failed')
            : unknownCount ? (acceptedCount ? 'partial' : 'unknown')
            : acceptedCount ? 'accepted' : record.status;
        return summary({ ...record, deliveryResults, acceptedCount, deliveredCount, failedCount, status }, true);
      });
      return res.status(200).json({
        success: true,
        data,
        pagination: { limit, offset, hasMore },
      });
    } catch (error) {
      console.error('Failed to list announcements:', error.message);
      return respond(res, 500, 'Failed to retrieve announcements.');
    }
  }
  return { createAnnouncement, listAnnouncementsByEvent };
}

module.exports = { ...createAnnouncementController(), createAnnouncementController, emailOf, boundedPage, configureQuery };
