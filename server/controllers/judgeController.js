const mongoose = require('mongoose');
const Judge = require('../models/Judge');
const Event = require('../models/Event');
const Team = require('../models/Team');
const Evaluation = require('../models/Evaluation');
const ResultReport = require('../models/ResultReport');
const ResultReportDelivery = require('../models/ResultReportDelivery');
const Announcement = require('../models/Announcement');
const EmailDelivery = require('../models/EmailDelivery');
const { hashInvitationToken, issueJudgeInvitation } = require('../services/invitationService');
const { createAuthController } = require('./authController');
const invitationAuthController = createAuthController();

function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

function toJudgeResponse(judge) {
  if (!judge) return null;
  const obj = typeof judge.toObject === 'function' ? judge.toObject() : judge;
  const safeJudge = { ...obj };
  delete safeJudge.invitationTokenHash;
  delete safeJudge.passwordHash;
  delete safeJudge.tokenVersion;
  const invitationStatus = safeJudge.invitationStatus === 'pending'
    && safeJudge.invitationExpiresAt
    && new Date(safeJudge.invitationExpiresAt).getTime() <= Date.now()
    ? 'expired'
    : safeJudge.invitationStatus;
  return {
    ...safeJudge,
    eventId: obj.eventId != null ? String(obj.eventId) : obj.eventId,
    judgeId: obj._id != null ? String(obj._id) : undefined,
    ...(invitationStatus ? { invitationStatus } : {}),
    assignedTeamIds: Array.isArray(obj.assignedTeamIds)
      ? obj.assignedTeamIds.map((id) => String(id))
      : [],
  };
}

function normalizeString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeAssignedTeamIds(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((id) => (id != null ? String(id).trim() : '')))];
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

function validateJudgePayload(payload = {}) {
  const errors = {};
  const name = normalizeString(payload.name);
  const email = normalizeString(payload.email).toLowerCase();
  const assignedTeamIds = normalizeAssignedTeamIds(
    payload.assignedTeamIds ?? payload.teamIds,
  );
  const statusInput = normalizeString(payload.status);
  const status = statusInput || (assignedTeamIds.length > 0 ? 'Active' : 'Pending');

  if (!name) errors.name = 'Enter the judge name.';
  else if (name.length > 100) errors.name = 'Judge name must be at most 100 characters.';
  if (!email) errors.email = 'Enter the judge email address.';
  else if (email.length > 254) errors.email = 'Judge email must be at most 254 characters.';
  else if (!isValidEmail(email)) errors.email = 'Enter a valid email address.';
  if (assignedTeamIds.some((id) => !isValidObjectId(id))) {
    errors.assignedTeamIds = 'Assigned team IDs must be valid.';
  }
  if (status && !['Pending', 'Active'].includes(status)) {
    errors.status = 'Status must be Pending or Active.';
  }

  return { errors, normalized: { name, email, assignedTeamIds, status: status || 'Pending' } };
}

async function ensureEventExists(eventId) {
  if (!isValidObjectId(eventId)) return { valid: false };
  const event = await Event.findById(eventId).select('_id').lean();
  if (!event) return { valid: true, exists: false };
  return { valid: true, exists: true };
}

async function ensureTeamsBelongToEvent(eventId, assignedTeamIds) {
  if (assignedTeamIds.length === 0) return { ok: true };
  const count = await Team.countDocuments({
    _id: { $in: assignedTeamIds },
    eventId,
  });
  if (count !== assignedTeamIds.length) {
    return { ok: false, error: 'One or more assigned teams do not belong to this event.' };
  }
  return { ok: true };
}

function handleDuplicateKeyError(error) {
  if (error && error.code === 11000) {
    return { success: false, error: 'A judge with this email address already exists for this event.' };
  }
  return null;
}
exports.createJudge = async (req, res) => {
  try {
    const { eventId } = req.params;
    const check = await ensureEventExists(eventId);
    if (!check.valid) {
      return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
    }
    if (!check.exists) {
      return res.status(404).json({ success: false, error: 'Event not found.' });
    }

    const { errors, normalized } = validateJudgePayload(req.body || {});
    if (Object.keys(errors).length > 0) {
      return res.status(400).json({
        success: false,
        error: 'The judge did not pass validation.',
        details: errors,
      });
    }

    const teamsCheck = await ensureTeamsBelongToEvent(eventId, normalized.assignedTeamIds);
    if (!teamsCheck.ok) {
      return res.status(400).json({ success: false, error: teamsCheck.error });
    }

    const judge = await Judge.create({ ...normalized, eventId, invitationStatus: 'pending' });
    let invitation;
    let latestJudge = judge;
    try {
      const event = await Event.findById(eventId).lean();
      invitation = await issueJudgeInvitation(judge, event);
      latestJudge = await Judge.findOne({ _id: judge._id, eventId }).lean() || judge;
    } catch (error) {
      console.error('Failed to prepare judge invitation:', error.message);
      invitation = { sent: false, message: 'Judge was added, but the invitation could not be prepared. Please resend it.' };
    }
    return res.status(201).json({ success: true, data: toJudgeResponse(latestJudge), invitation });
  } catch (error) {
    console.error('Failed to create judge:', error);
    const duplicate = handleDuplicateKeyError(error);
    if (duplicate) return res.status(409).json(duplicate);
    if (error.name === 'ValidationError') {
      return res.status(400).json({ success: false, error: error.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to create the judge.' });
  }
};

exports.addJudgeTeam = async (req, res) => {
  try {
    const { judgeId, teamId } = req.params;
    const { eventId } = req.query;
    if (!isValidObjectId(judgeId)) return res.status(400).json({ success: false, error: 'A valid judgeId is required.' });
    if (!isValidObjectId(teamId)) return res.status(400).json({ success: false, error: 'A valid teamId is required.' });
    if (!isValidObjectId(eventId)) return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
    const judge = await Judge.findOne({ _id: judgeId, eventId }).select('eventId').lean();
    if (!judge) return res.status(404).json({ success: false, error: 'Judge not found.' });
    const team = await Team.findOne({ _id: teamId, eventId: judge.eventId }).select('_id').lean();
    if (!team) return res.status(400).json({ success: false, error: 'The team does not belong to this judge\'s event.' });
    const updated = await Judge.findByIdAndUpdate(judgeId, { $addToSet: { assignedTeamIds: teamId }, $set: { status: 'Active' } }, { returnDocument: 'after', runValidators: true }).lean();
    return res.status(200).json({ success: true, data: toJudgeResponse(updated) });
  } catch (error) {
    console.error('Failed to assign team:', error);
    return res.status(500).json({ success: false, error: 'Failed to assign the team.' });
  }
};

exports.removeJudgeTeam = async (req, res) => {
  try {
    const { judgeId, teamId } = req.params;
    const { eventId } = req.query;
    if (!isValidObjectId(judgeId)) return res.status(400).json({ success: false, error: 'A valid judgeId is required.' });
    if (!isValidObjectId(teamId)) return res.status(400).json({ success: false, error: 'A valid teamId is required.' });
    if (!isValidObjectId(eventId)) return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
    const team = await Team.findOne({ _id: teamId, eventId }).select('_id').lean();
    if (!team) return res.status(404).json({ success: false, error: 'Team not found for this event.' });
    const judge = await Judge.findOneAndUpdate({ _id: judgeId, eventId }, { $pull: { assignedTeamIds: teamId } }, { returnDocument: 'after' }).lean();
    if (!judge) return res.status(404).json({ success: false, error: 'Judge not found.' });
    return res.status(200).json({ success: true, data: toJudgeResponse(judge) });
  } catch (error) {
    console.error('Failed to remove team assignment:', error);
    return res.status(500).json({ success: false, error: 'Failed to remove the team assignment.' });
  }
};

exports.listJudgesByEvent = async (req, res) => {
  try {
    const { eventId } = req.params;
    const check = await ensureEventExists(eventId);
    if (!check.valid) {
      return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
    }
    if (!check.exists) {
      return res.status(404).json({ success: false, error: 'Event not found.' });
    }

    await Judge.updateMany(
      { eventId, invitationStatus: 'pending', invitationExpiresAt: { $lte: new Date() } },
      { $set: { invitationStatus: 'expired' } },
    );
    const judges = await Judge.find({ eventId }).sort({ createdAt: 1 }).lean();
    return res.status(200).json({ success: true, data: judges.map(toJudgeResponse) });
  } catch (error) {
    console.error('Failed to list judges:', error);
    return res.status(500).json({ success: false, error: 'Failed to retrieve judges.' });
  }
};
exports.getJudge = async (req, res) => {
  try {
    const { judgeId } = req.params;
    const { eventId } = req.query;
    if (!isValidObjectId(judgeId)) {
      return res.status(400).json({ success: false, error: 'A valid judgeId is required.' });
    }
    if (!isValidObjectId(eventId)) return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
    const judge = await Judge.findOne({ _id: judgeId, eventId }).lean();
    if (!judge) {
      return res.status(404).json({ success: false, error: 'Judge not found.' });
    }
    return res.status(200).json({ success: true, data: toJudgeResponse(judge) });
  } catch (error) {
    console.error('Failed to get judge:', error);
    return res.status(500).json({ success: false, error: 'Failed to retrieve the judge.' });
  }
};

exports.updateJudge = async (req, res) => {
  try {
    const { judgeId } = req.params;
    const { eventId } = req.body || {};
    if (!isValidObjectId(judgeId)) {
      return res.status(400).json({ success: false, error: 'A valid judgeId is required.' });
    }
    const eventCheck = await ensureEventExists(eventId);
    if (!eventCheck.valid) return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
    if (!eventCheck.exists) return res.status(404).json({ success: false, error: 'Event not found.' });

    const existing = await Judge.findOne({ _id: judgeId, eventId }).select('eventId name email assignedTeamIds invitationStatus').lean();
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Judge not found.' });
    }

    const payload = req.body || {};
    const merged = {
      name: typeof payload.name === 'string' ? payload.name : existing.name,
      email: typeof payload.email === 'string' ? payload.email : existing.email,
      assignedTeamIds: Array.isArray(payload.assignedTeamIds)
        ? payload.assignedTeamIds
        : (Array.isArray(payload.teamIds) ? payload.teamIds : existing.assignedTeamIds),
      status: typeof payload.status === 'string' ? payload.status : undefined,
    };
    const { errors, normalized } = validateJudgePayload(merged);
    if (Object.keys(errors).length > 0) {
      return res.status(400).json({
        success: false,
        error: 'The judge did not pass validation.',
        details: errors,
      });
    }

    const teamsCheck = await ensureTeamsBelongToEvent(existing.eventId, normalized.assignedTeamIds);
    if (!teamsCheck.ok) {
      return res.status(400).json({ success: false, error: teamsCheck.error });
    }

    const emailChanged = String(existing.email || '').trim().toLowerCase() !== normalized.email;
    const acceptedEmailChanged = emailChanged && existing.invitationStatus === 'accepted';
    const update = {
      $set: {
        name: normalized.name,
        email: normalized.email,
        status: normalized.status,
      },
    };
    if (Array.isArray(payload.assignedTeamIds) || Array.isArray(payload.teamIds)) {
      update.$set.assignedTeamIds = normalized.assignedTeamIds;
    }
    if (acceptedEmailChanged) {
      update.$set.invitationStatus = 'pending';
      update.$inc = { tokenVersion: 1 };
      update.$unset = { invitationAcceptedAt: 1, invitationTokenHash: 1, invitationExpiresAt: 1 };
    }
    const judge = await Judge.findByIdAndUpdate(judgeId, update, {
      returnDocument: 'after',
      runValidators: true,
    }).lean();
    if (acceptedEmailChanged) {
      await invitationAuthController.revokeJudgeSessions(judgeId);
    }
    let invitation;
    if (emailChanged) {
      const event = await Event.findById(eventId).lean();
      try {
        invitation = await issueJudgeInvitation(judge, event);
      } catch (error) {
        console.error('Failed to refresh judge invitation:', error.message);
        invitation = { sent: false, message: 'Judge was updated, but the new invitation could not be sent. Please resend it.' };
      }
    }
    const latestJudge = await Judge.findOne({ _id: judgeId, eventId }).lean();
    return res.status(200).json({ success: true, data: toJudgeResponse(latestJudge || judge), ...(invitation ? { invitation } : {}) });
  } catch (error) {
    console.error('Failed to update judge:', error);
    const duplicate = handleDuplicateKeyError(error);
    if (duplicate) return res.status(409).json(duplicate);
    if (error.name === 'ValidationError') {
      return res.status(400).json({ success: false, error: error.message });
    }
    return res.status(500).json({ success: false, error: 'Failed to update the judge.' });
  }
};

function normalizeInvitationToken(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : '';
}

async function findInvitation(token, res) {
  const normalizedToken = normalizeInvitationToken(token);
  if (!normalizedToken) {
    res.status(400).json({ success: false, error: 'This invitation link is invalid.' });
    return null;
  }
  const judge = await Judge.findOne({
    invitationTokenHash: hashInvitationToken(normalizedToken),
    invitationStatus: { $in: ['pending', 'expired'] },
  });
  if (!judge) {
    res.status(400).json({ success: false, error: 'This invitation link is invalid or has already been used.' });
    return null;
  }
  if (judge.invitationStatus === 'expired') {
    res.status(410).json({ success: false, error: 'This invitation has expired. Please ask the organizer to resend the invitation.' });
    return null;
  }
  const expiresAt = judge.invitationExpiresAt ? new Date(judge.invitationExpiresAt) : null;
  if (!expiresAt || expiresAt.getTime() <= Date.now()) {
    await Judge.updateOne(
      { _id: judge._id, eventId: judge.eventId, invitationStatus: 'pending', invitationTokenHash: hashInvitationToken(normalizedToken) },
      { $set: { invitationStatus: 'expired' } },
    );
    res.status(410).json({ success: false, error: 'This invitation has expired. Please ask the organizer to resend the invitation.' });
    return null;
  }
  const event = await Event.findById(judge.eventId).lean();
  if (!event || String(judge.eventId) !== String(event._id)) {
    res.status(404).json({ success: false, error: 'The event for this invitation could not be found.' });
    return null;
  }
  return { judge, event, token: normalizedToken };
}

exports.previewJudgeInvitation = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const invitation = await findInvitation(req.params.token, res);
    if (!invitation) return;
    return res.status(200).json({
      success: true,
      data: {
        judgeName: invitation.judge.name,
        eventName: invitation.event.name,
        eventDate: invitation.event.date,
        invitationStatus: 'pending',
        expiresAt: invitation.judge.invitationExpiresAt,
      },
    });
  } catch (error) {
    console.error('Failed to load judge invitation:', error.message);
    return res.status(500).json({ success: false, error: 'Unable to load this invitation right now.' });
  }
};

exports.acceptJudgeInvitation = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const invitation = await findInvitation(req.body?.token, res);
    if (!invitation) return;
    const now = new Date();
    const accepted = await Judge.findOneAndUpdate(
      {
        _id: invitation.judge._id,
        eventId: invitation.event._id,
        invitationStatus: 'pending',
        invitationTokenHash: hashInvitationToken(invitation.token),
        invitationExpiresAt: { $gt: now },
      },
      {
        $set: { invitationStatus: 'accepted', invitationAcceptedAt: now },
        $inc: { tokenVersion: 1 },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean();
    if (!accepted) {
      return res.status(409).json({ success: false, error: 'This invitation link is no longer valid. Please ask the organizer for a new invitation.' });
    }
    let session;
    try {
      session = await invitationAuthController.issueJudgeInvitationSession(accepted, res);
    } catch (error) {
      await Judge.updateOne(
        { _id: accepted._id, eventId: accepted.eventId, invitationStatus: 'accepted', invitationTokenHash: hashInvitationToken(invitation.token) },
        { $set: { invitationStatus: 'pending' }, $unset: { invitationAcceptedAt: 1 } },
      );
      throw error;
    }
    await Judge.updateOne(
      { _id: accepted._id, eventId: accepted.eventId, invitationStatus: 'accepted', invitationTokenHash: hashInvitationToken(invitation.token) },
      { $unset: { invitationTokenHash: 1, invitationExpiresAt: 1 } },
    );
    return res.status(200).json({
      success: true,
      data: { ...session, eventId: String(accepted.eventId), judgeId: String(accepted._id), invitationStatus: 'accepted' },
    });
  } catch (error) {
    console.error('Failed to accept judge invitation:', error.message);
    return res.status(500).json({ success: false, error: 'Unable to accept this invitation right now.' });
  }
};

exports.resendJudgeInvitation = async (req, res) => {
  try {
    const { judgeId } = req.params;
    const { eventId } = req.query;
    if (!isValidObjectId(judgeId) || !isValidObjectId(eventId)) {
      return res.status(400).json({ success: false, error: 'A valid eventId and judgeId are required.' });
    }
    const judge = await Judge.findOne({ _id: judgeId, eventId }).select('+invitationTokenHash').lean();
    if (!judge) return res.status(404).json({ success: false, error: 'Judge not found for this event.' });
    if (judge.invitationStatus === 'accepted') {
      return res.status(409).json({ success: false, error: 'This judge has already accepted the invitation.' });
    }
    const event = await Event.findById(eventId).lean();
    if (!event) return res.status(404).json({ success: false, error: 'Event not found.' });
    const invitation = await issueJudgeInvitation(judge, event);
    const latestJudge = await Judge.findOne({ _id: judgeId, eventId }).lean();
    return res.status(200).json({ success: true, data: toJudgeResponse(latestJudge || judge), invitation });
  } catch (error) {
    console.error('Failed to resend judge invitation:', error.message);
    return res.status(500).json({ success: false, error: 'Unable to resend the invitation right now.' });
  }
};

exports.sendJudgeInvitations = async (req, res) => {
  try {
    const { eventId } = req.params;
    const eventCheck = await ensureEventExists(eventId);
    if (!eventCheck.valid) return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
    if (!eventCheck.exists) return res.status(404).json({ success: false, error: 'Event not found.' });

    const recipientMode = req.body?.recipientMode;
    if (!['all', 'specific'].includes(recipientMode)) {
      return res.status(400).json({ success: false, error: 'Choose all judges or specific judges.' });
    }

    let selectedIds = [];
    if (recipientMode === 'specific') {
      if (!Array.isArray(req.body?.judgeIds) || req.body.judgeIds.length === 0) {
        return res.status(400).json({ success: false, error: 'Select at least one judge.' });
      }
      selectedIds = [...new Set(req.body.judgeIds.map((id) => String(id).trim()))];
      if (selectedIds.some((id) => !isValidObjectId(id))) {
        return res.status(400).json({ success: false, error: 'One or more judge IDs are invalid.' });
      }
      if (selectedIds.length > 500) return res.status(400).json({ success: false, error: 'Select no more than 500 judges at a time.' });
    }

    const query = { eventId, invitationStatus: { $ne: 'accepted' } };
    if (recipientMode === 'specific') query._id = { $in: selectedIds };
    const judges = await Judge.find(query).lean();
    if (recipientMode === 'specific' && judges.length !== selectedIds.length) {
      return res.status(400).json({ success: false, error: 'One or more selected judges do not belong to this event or have already accepted.' });
    }
    if (judges.length === 0) return res.status(400).json({ success: false, error: 'There are no judges eligible for an invitation.' });

    const event = await Event.findById(eventId).lean();
    if (!event) return res.status(404).json({ success: false, error: 'Event not found.' });

    const outcomes = [];
    for (let index = 0; index < judges.length; index += 5) {
      const batch = await Promise.all(judges.slice(index, index + 5).map(async (judge) => {
        try {
          return await issueJudgeInvitation(judge, event);
        } catch (error) {
          console.error('Failed to issue a judge invitation:', error.message);
          return { accepted: false, status: 'failed', message: 'Unable to prepare this invitation.' };
        }
      }));
      outcomes.push(...batch);
    }

    const acceptedCount = outcomes.filter((outcome) => outcome?.accepted).length;
    const failedCount = outcomes.length - acceptedCount;
    const status = acceptedCount === 0 ? 'failed' : failedCount === 0 ? 'accepted' : 'partial_accepted';
    return res.status(200).json({
      success: true,
      data: {
        acceptedCount,
        failedCount,
        status,
        message: status === 'accepted' ? 'Brevo accepted all invitation emails; delivery is not yet confirmed.'
          : status === 'partial_accepted' ? 'Brevo accepted some invitation emails; other submissions failed or have an unknown result.'
            : (outcomes.find((outcome) => outcome?.message)?.message || 'No invitations were accepted by Brevo.'),
        recipients: outcomes.map((outcome, index) => ({
          accepted: Boolean(outcome?.accepted), status: outcome?.status || 'failed',
          messageId: outcome?.messageId || '', message: outcome?.message || '',
          judgeId: String(judges[index]?._id || ''),
        })),
      },
    });
  } catch (error) {
    console.error('Failed to send judge invitations:', error.message);
    return res.status(500).json({ success: false, error: 'Unable to send judge invitations right now.' });
  }
};

exports.deleteJudge = async (req, res) => {
  try {
    const { judgeId } = req.params;
    const { eventId } = req.query;
    if (!isValidObjectId(judgeId)) {
      return res.status(400).json({ success: false, error: 'A valid judgeId is required.' });
    }
    if (!isValidObjectId(eventId)) return res.status(400).json({ success: false, error: 'A valid eventId is required.' });
    const session = await mongoose.startSession();
    let deletedJudge = null;
    try {
      await session.withTransaction(async () => {
        const judge = await Judge.findOne({ _id: judgeId, eventId }).session(session).lean();
        if (!judge) return;
        await Evaluation.deleteMany({ eventId: judge.eventId, judgeId: judge._id }, { session });
        await ResultReportDelivery.deleteMany({ event: judge.eventId }, { session });
        await ResultReport.deleteMany({ event: judge.eventId }, { session });
        await EmailDelivery.deleteMany({
          eventId: judge.eventId,
          $or: [
            { category: 'judge_invitation', contextId: String(judge._id) },
            { category: 'result_report' },
          ],
        }, { session });
        await Announcement.updateMany(
          { eventId: judge.eventId, recipientIds: String(judge._id) },
          { $pull: { recipientIds: String(judge._id) } },
          { session },
        );
        await Team.updateMany(
          { eventId: judge.eventId },
          { $pull: { judges: { $in: [String(judge._id), judge.name] } } },
          { session },
        );
        deletedJudge = await Judge.findOneAndDelete({ _id: judge._id, eventId: judge.eventId }).session(session).lean();
      });
    } finally {
      await session.endSession();
    }
    if (!deletedJudge) {
      return res.status(404).json({ success: false, error: 'Judge not found.' });
    }
    return res.status(200).json({ success: true, data: toJudgeResponse(deletedJudge) });
  } catch (error) {
    console.error('Failed to delete judge:', error);
    return res.status(500).json({ success: false, error: 'Failed to delete the judge.' });
  }
};
