import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api as API } from '../auth/api';
import OrganizerLayout from './OrganizerLayout';
import './OrganizerDashboard.css';
import './OrganizerAnnouncements.css';
import './JudgeInvitationTemplate.css';

const idOf = (row) => String(row?.judgeId || row?.teamId || row?._id || row?.id || '');
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const getError = (error, fallback) => error?.response?.data?.error || fallback;
const formatEventDate = (value) => {
  if (!value) return 'To be announced';
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? 'To be announced' : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
};

function OrganizerAnnouncements() {
  const { eventId = '' } = useParams();
  const [event, setEvent] = useState(null);
  const [judges, setJudges] = useState([]);
  const [teams, setTeams] = useState([]);
  const [history, setHistory] = useState([]);
  const [communicationType, setCommunicationType] = useState('announcement');
  const [audienceType, setAudienceType] = useState('judges');
  const [recipientMode, setRecipientMode] = useState('all');
  const [selectedIds, setSelectedIds] = useState([]);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [showEmailPreview, setShowEmailPreview] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const announcementRequestId = useRef(null);
  const historyPollInFlight = useRef(false);

  async function loadHistory() {
    const result = await API.get(`/events/${encodeURIComponent(eventId)}/announcements`);
    setHistory(Array.isArray(result.data?.data) ? result.data.data : []);
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const [eventResult, judgesResult, teamsResult, historyResult] = await Promise.all([
          API.get(`/events/${encodeURIComponent(eventId)}`),
          API.get(`/events/${encodeURIComponent(eventId)}/judges`),
          API.get(`/events/${encodeURIComponent(eventId)}/teams`),
          API.get(`/events/${encodeURIComponent(eventId)}/announcements`),
        ]);
        if (cancelled) return;
        const eventData = eventResult.data?.data;
        const scopedId = String(eventData?.eventId || eventData?._id || eventId);
        if (!eventResult.data?.success || scopedId !== String(eventId)) throw new Error('Unable to load this event.');
        setEvent(eventData);
        setJudges((judgesResult.data?.data || []).filter((item) => String(item.eventId) === scopedId));
        setTeams((teamsResult.data?.data || []).filter((item) => String(item.eventId) === scopedId));
        setHistory(historyResult.data?.data || []);
      } catch (loadError) {
        if (!cancelled) setError(getError(loadError, 'Unable to load this event.'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [eventId]);

  const hasSendingAnnouncements = history.some((record) => record.status === 'sending');
  useEffect(() => {
    if (!hasSendingAnnouncements) return undefined;
    let active = true;
    const timer = globalThis.setInterval(async () => {
      if (historyPollInFlight.current) return;
      historyPollInFlight.current = true;
      try {
        const result = await API.get(`/events/${encodeURIComponent(eventId)}/announcements`);
        if (active) setHistory(Array.isArray(result.data?.data) ? result.data.data : []);
      } catch {
        if (active) setNotice('The announcement is still processing, but its latest delivery status could not be refreshed.');
      } finally {
        historyPollInFlight.current = false;
      }
    }, 5000);
    return () => {
      active = false;
      globalThis.clearInterval(timer);
    };
  }, [eventId, hasSendingAnnouncements]);

  const audience = audienceType === 'judges' ? judges : teams;
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const chosen = recipientMode === 'all' ? audience : audience.filter((row) => selected.has(idOf(row)));
  const emails = chosen.flatMap((row) => audienceType === 'judges'
    ? [String(row.email || '').trim().toLowerCase()]
    : (Array.isArray(row.members) ? row.members : []).map((member) => String(member.email || '').trim().toLowerCase()))
    .filter((email) => emailPattern.test(email));
  const recipientCount = new Set(emails).size;
  const selectedCount = chosen.length;
  const eligibleJudges = judges.filter((judge) => judge.invitationStatus !== 'accepted');
  const invitationRecipients = recipientMode === 'all'
    ? eligibleJudges
    : judges.filter((judge) => selected.has(idOf(judge)) && judge.invitationStatus !== 'accepted');

  function changeCommunicationType(value) {
    setCommunicationType(value);
    setError('');
    setNotice('');
    setSelectedIds([]);
    setRecipientMode('all');
    if (value === 'judge-invitation') setAudienceType('judges');
    else {
      setSubject(''); setMessage('');
      setShowEmailPreview(false);
    }
  }

  function changeAudience(value) {
    setAudienceType(value);
    setSelectedIds([]);
    setRecipientMode('all');
    setError('');
    setNotice('');
    setSubject(''); setMessage('');
    setShowEmailPreview(false);
  }
  function toggleRecipient(id) {
    setSelectedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  const announcementSubject = subject;
  const announcementMessage = message;
  const hasValidAnnouncementRecipients = recipientCount > 0 && (recipientMode !== 'specific' || selectedCount > 0);
  const hasValidAnnouncementContent = Boolean(subject.trim() && message.trim());
  const canPreviewAnnouncement = hasValidAnnouncementContent;
  const canSendAnnouncement = hasValidAnnouncementRecipients && canPreviewAnnouncement;

  async function sendAnnouncement() {
    setSending(true);
    setError('');
    setNotice('');
    try {
      if (communicationType === 'judge-invitation') {
        const response = await API.post(`/events/${encodeURIComponent(eventId)}/judge-invitations`, {
          recipientMode,
          ...(recipientMode === 'specific' ? { judgeIds: selectedIds } : {}),
        });
        const result = response.data?.data;
        const deliveryNotice = `${result?.message || 'Invitation processing finished.'} ${result?.acceptedCount ?? 0} accepted, ${result?.failedCount ?? 0} failed.`;
        if (result?.status === 'failed') setError(deliveryNotice);
        else setNotice(deliveryNotice);
        const judgeResponse = await API.get(`/events/${encodeURIComponent(eventId)}/judges`);
        setJudges((judgeResponse.data?.data || []).filter((item) => String(item.eventId) === String(eventId)));
        setSelectedIds([]);
        setRecipientMode('all');
        return;
      }
      const response = await API.post(`/events/${encodeURIComponent(eventId)}/announcements`, {
        requestId: announcementRequestId.current || (announcementRequestId.current = globalThis.crypto?.randomUUID?.() || `announcement-${Date.now()}-${Math.random().toString(36).slice(2)}`),
        audienceType, recipientMode,
        ...(recipientMode === 'specific' ? { recipientIds: selectedIds } : {}),
        subject: announcementSubject.trim(), message: announcementMessage.trim(),
      });
      const delivery = response.data?.data;
      announcementRequestId.current = null;
      const deliveryNotice = delivery?.status === 'sending'
        ? response.data?.deliveryMessage || 'Announcement accepted for processing.'
        : `${response.data?.deliveryMessage || 'Announcement processing finished.'} ${delivery?.acceptedCount ?? 0} accepted, ${delivery?.deliveredCount ?? 0} delivered, ${delivery?.failedCount ?? 0} failed.`;
      if (delivery?.status === 'failed' || delivery?.status === 'partial' || delivery?.status === 'partial_accepted') setError(deliveryNotice);
      else setNotice(deliveryNotice);
      if (['accepted', 'sent', 'sending'].includes(delivery?.status)) {
        setSubject(''); setMessage(''); setSelectedIds([]); setRecipientMode('all');
      }
      try {
        await loadHistory();
      } catch {
        setNotice('The announcement was accepted for processing, but its latest delivery status could not be refreshed.');
      }
    } catch (sendError) {
      setError(getError(sendError, 'Unable to send this announcement.'));
    } finally {
      setSending(false); setConfirming(false);
    }
  }

  return (
    <OrganizerLayout activeKey="events" wrapperClassName="announcements-page" contentClassName="announcements-content" eventId={eventId}>
      <header className="announcements-header"><div>
        <Link className="announcement-back" to={`/organizer/events/${encodeURIComponent(eventId)}`}>← Event Workspace</Link>
        <p className="announcement-eyebrow">{event?.name || 'Event'}</p><h1>Announcements</h1><p>Send event updates to judges or team members.</p>
      </div></header>
      {loading ? <section className="announcement-panel"><p>Loading event and recipients…</p></section>
        : error && !event ? <section className="announcement-panel" role="alert"><p>{error}</p></section>
          : <>
            {error && <p className="announcement-alert" role="alert">{error}</p>}
            {notice && <p className="announcement-notice" role="status">{notice}</p>}
            <section className="announcement-template-picker" aria-label="Communication type">
              <button type="button" className={communicationType === 'announcement' ? 'active' : ''} onClick={() => changeCommunicationType('announcement')}>
                <span>GENERAL ANNOUNCEMENT</span><strong>Write an event update</strong><small>Send a custom message to judges or teams.</small>
              </button>
              <button type="button" className={communicationType === 'judge-invitation' ? 'active' : ''} onClick={() => changeCommunicationType('judge-invitation')}>
                <span>SECURE TEMPLATE</span><strong>Judge Invitation</strong><small>Send a personalized, single-use invitation link.</small>
              </button>
            </section>
            <div className={`announcement-layout ${communicationType === 'announcement' ? 'announcement-layout-simple' : ''}`}>
              <section className="announcement-panel announcement-composer" aria-labelledby="announcement-compose-title">
                <div className="announcement-panel-heading"><div><span>{communicationType === 'judge-invitation' ? 'SECURE INVITATION' : 'COMPOSE'}</span><h2 id="announcement-compose-title">{communicationType === 'judge-invitation' ? 'Invite judges' : 'New announcement'}</h2></div></div>
                {communicationType === 'announcement' && <div className="announcement-field"><span className="announcement-label">Audience</span>
                  <div className="announcement-segmented"><button type="button" className={audienceType === 'judges' ? 'active' : ''} onClick={() => changeAudience('judges')}>Judges <small>{judges.length}</small></button>
                    <button type="button" className={audienceType === 'teams' ? 'active' : ''} onClick={() => changeAudience('teams')}>Teams <small>{teams.length}</small></button></div>
                </div>}
                <div className="announcement-field"><span className="announcement-label">Recipients</span>
                  <div className="announcement-radio-row"><label><input type="radio" name="recipientMode" checked={recipientMode === 'all'} onChange={() => { setRecipientMode('all'); setSelectedIds([]); }} /> All</label>
                    <label><input type="radio" name="recipientMode" checked={recipientMode === 'specific'} onChange={() => setRecipientMode('specific')} /> Specific</label></div>
                </div>
                {communicationType === 'announcement' && <p className="announcement-selection-count">{recipientCount} recipient email{recipientCount === 1 ? '' : 's'}</p>}
                {recipientMode === 'specific' && communicationType === 'announcement' && <div className="announcement-recipient-list" aria-label={`Select ${audienceType}`}>
                  {audienceType === 'teams' && <p className="announcement-help">Every member with an email on a selected team will receive the message. Duplicate email addresses are sent once.</p>}
                  {audience.map((item) => {
                    const id = idOf(item);
                    const memberEmails = audienceType === 'teams' ? new Set((item.members || []).map((member) => String(member.email || '').trim().toLowerCase()).filter((email) => emailPattern.test(email))).size : 1;
                    return <label className="announcement-recipient" key={id}><input type="checkbox" checked={selected.has(id)} onChange={() => toggleRecipient(id)} />
                      <span className="announcement-recipient-copy"><strong>{audienceType === 'judges' ? item.name : `${item.teamNumber || item.number || 'Team'} — ${item.teamName || item.name || ''}`}</strong>
                        {audienceType === 'judges' ? <small>{item.email}</small> : <small>Members: {(item.members || []).length} · Recipients: {memberEmails} email{memberEmails === 1 ? '' : 's'}</small>}</span></label>;
                  })}
                  {audience.length === 0 && <p className="announcement-help">No {audienceType} belong to this event yet.</p>}
                  <p className="announcement-selection-count">{selectedCount} {audienceType} selected</p>
                </div>}
                {recipientMode === 'specific' && communicationType === 'judge-invitation' && <div className="announcement-recipient-list" aria-label="Select event judges">
                  {judges.map((judge) => {
                    const id = idOf(judge);
                    const accepted = judge.invitationStatus === 'accepted';
                    const status = judge.invitationStatus || 'Not invited';
                    return <label className={`announcement-recipient ${accepted ? 'announcement-recipient-disabled' : ''}`} key={id}>
                      <input type="checkbox" checked={selected.has(id)} disabled={accepted} onChange={() => toggleRecipient(id)} />
                      <span className="announcement-recipient-copy"><strong>{judge.name}</strong><small>{judge.email}</small></span>
                      <span className={`invitation-status invitation-status-${status.toLowerCase()}`}>{status}</span>
                    </label>;
                  })}
                  {judges.length === 0 && <p className="announcement-help">No judges belong to this event yet.</p>}
                  <p className="announcement-selection-count">{invitationRecipients.length} eligible judge{invitationRecipients.length === 1 ? '' : 's'} selected</p>
                </div>}
                {communicationType === 'announcement' ? <>
                  <label className="announcement-field"><span className="announcement-label">Subject</span><input maxLength={200} value={subject} onChange={(eventValue) => setSubject(eventValue.target.value)} placeholder="Event update" /></label>
                  <label className="announcement-field"><span className="announcement-label">Message</span><textarea maxLength={10000} rows={7} value={message} onChange={(eventValue) => setMessage(eventValue.target.value)} placeholder="Write your announcement…" /><small className="announcement-character-count">{message.length} / 10000</small></label>
                  {canPreviewAnnouncement && <button className="announcement-preview-button" type="button" onClick={() => setShowEmailPreview(true)}>Preview</button>}
                </> : <>
                  <button className="announcement-preview-button" type="button" onClick={() => setShowEmailPreview(true)}>Preview email</button>
                  <div className="invitation-email-preview">
                  <div className="invitation-email-preview-top"><span>SCOREFLOW</span><small>JUDGE INVITATION</small></div>
                  <div className="invitation-email-preview-body">
                    <p className="invitation-preview-subject">{`Invitation to Judge — ${event?.name || 'Event name'}`}</p>
                    <p>Dear {invitationRecipients[0]?.name || 'Judge Name'},</p>
                    <p>You have been invited to serve as a judge for <strong>{event?.name || 'Event name'}</strong>.</p>
                    <p className="invitation-preview-date"><strong>Event Date:</strong> {formatEventDate(event?.date)}</p>
                    <p>Please click the button below to accept your invitation and access your Judge Dashboard.</p>
                    <p className="invitation-preview-button-wrap"><span className="invitation-preview-button">Accept Invitation</span></p>
                    <p>Thank you,<br /><strong>ScoreFlow Team</strong></p>
                    <small>This secure invitation link is single-use and expires in 48 hours.</small>
                  </div>
                  <div className="announcement-preview-foot"><span>{recipientMode === 'all' ? 'All eligible judges' : 'Specific judges'}</span><strong>{invitationRecipients.length} invitation{invitationRecipients.length === 1 ? '' : 's'}</strong></div>
                  </div>
                </>}
                <button className="announcement-send-button" type="button"
                  disabled={sending || (communicationType === 'announcement' && !canSendAnnouncement) || (communicationType === 'judge-invitation' && (invitationRecipients.length === 0))}
                  onClick={() => setConfirming(true)}>{communicationType === 'judge-invitation' ? 'Review and Send Invitations' : 'Review and Send'}</button>
              </section>
              {communicationType === 'judge-invitation' && <aside className="announcement-side-note"><span>INVITATION SUMMARY</span><strong>{invitationRecipients.length}</strong><p>eligible judge{invitationRecipients.length === 1 ? '' : 's'} will receive an individual secure invitation.</p><small>Accepted invitations are skipped. Each invitation gets its own expiring link.</small></aside>}
            </div>
            <section className="announcement-panel announcement-history" aria-labelledby="announcement-history-title">
              <div className="announcement-panel-heading"><div><span>EVENT RECORD</span><h2 id="announcement-history-title">Announcement history</h2></div><small>{history.length} {history.length === 1 ? 'announcement' : 'announcements'}</small></div>
              {history.length ? <div className="announcement-history-list">{history.map((item) => <article className="announcement-history-item" key={item._id}>
                <div className="announcement-history-title"><strong>{item.subject}</strong><span className={`announcement-status announcement-status-${item.status}`}>{item.status}</span></div>
                <p>{item.audienceType === 'judges' ? 'Judges' : 'Teams'} · {item.recipientMode === 'all' ? 'All recipients' : 'Specific recipients'} · {item.recipientCount ?? item.sentCount + item.failedCount} recipients</p>
                <small>{item.acceptedCount ?? item.sentCount} accepted · {item.deliveredCount ?? 0} delivered · {item.failedCount} failed · {item.sentAt ? new Date(item.sentAt).toLocaleString() : new Date(item.createdAt).toLocaleString()}</small>
              </article>)}</div> : <p className="announcement-empty">No announcements have been sent for this event.</p>}
            </section>
          </>}
      {showEmailPreview && <div className="announcement-confirm-backdrop" role="presentation" onMouseDown={(eventValue) => { if (eventValue.target === eventValue.currentTarget) setShowEmailPreview(false); }}><section className="announcement-email-preview-dialog" role="dialog" aria-modal="true" aria-labelledby="email-preview-title">
        <div className="announcement-email-preview-dialog-heading"><div><span>EMAIL PREVIEW</span><h2 id="email-preview-title">{communicationType === 'judge-invitation' ? 'Judge invitation' : 'Announcement'}</h2></div><button type="button" aria-label="Close email preview" onClick={() => setShowEmailPreview(false)}>×</button></div>
        <div className="announcement-email-preview-subject"><small>SUBJECT</small><strong>{communicationType === 'judge-invitation' ? `Invitation to Judge — ${event?.name || 'Event name'}` : announcementSubject}</strong></div>
        {communicationType === 'judge-invitation' ? <div className="invitation-email-preview announcement-email-preview-content"><div className="invitation-email-preview-top"><span>SCOREFLOW</span><small>JUDGE INVITATION</small></div><div className="invitation-email-preview-body">
          <p className="announcement-preview-kicker">JUDGE INVITATION</p><h3>Invitation to Judge</h3><p>Dear {invitationRecipients[0]?.name || 'Judge Name'},</p><p>You have been invited to serve as a judge for <strong>{event?.name || 'Event name'}</strong>.</p><p className="invitation-preview-date"><strong>Event Date:</strong> {formatEventDate(event?.date)}</p>
          <p>Please click the button below to accept your invitation and access your Judge Dashboard.</p>
          <p className="invitation-preview-button-wrap"><span className="invitation-preview-button">Accept Invitation</span></p><p>Thank you,<br /><strong>ScoreFlow Team</strong></p><small>This secure invitation link is single-use and expires in 48 hours.</small>
          <p className="announcement-preview-link-note">Each judge receives their own secure invitation link when you send.</p>
        </div></div> : <article className="announcement-email-preview-content"><div className="announcement-email-preview-brand">SCOREFLOW</div><p className="announcement-preview-event-label">Announcement for {event?.name || 'ScoreFlow event'}</p><h3>{announcementSubject}</h3><p className="announcement-preview-body">{announcementMessage}</p></article>}
        <div className="announcement-confirm-actions"><button type="button" className="announcement-cancel-button" onClick={() => setShowEmailPreview(false)}>Back to editing</button></div>
      </section></div>}
      {confirming && <div className="announcement-confirm-backdrop" role="presentation"><section className="announcement-confirm" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
        <span>{communicationType === 'judge-invitation' ? 'CONFIRM DELIVERY' : 'REVIEW'}</span><h2 id="confirm-title">{communicationType === 'judge-invitation' ? 'Send judge invitations?' : 'Review announcement'}</h2>
        {communicationType === 'judge-invitation' ? <p><strong>{invitationRecipients.length}</strong> eligible judges will receive personalized secure invitations.</p> : <>
          <p><strong>{recipientMode === 'all' ? `All ${audienceType}` : `${selectedCount} selected ${audienceType}`}</strong> · {recipientCount} email{recipientCount === 1 ? '' : 's'}</p>
          <div className="announcement-review-email"><small>SUBJECT</small><strong>{subject}</strong><small>MESSAGE</small><p>{message}</p></div>
        </>}
        <div className="announcement-confirm-actions"><button type="button" className="announcement-cancel-button" onClick={() => setConfirming(false)} disabled={sending}>{communicationType === 'judge-invitation' ? 'Review message' : 'Edit'}</button><button type="button" className="announcement-send-button" onClick={sendAnnouncement} disabled={sending}>{sending ? 'Sending…' : 'Send'}</button></div>
      </section></div>}
    </OrganizerLayout>
  );
}

export default OrganizerAnnouncements;
