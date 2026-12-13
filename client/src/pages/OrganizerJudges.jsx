import { useEffect, useState } from 'react';
import { api as API } from '../auth/api';
import { Link, useParams } from 'react-router-dom';
import OrganizerLayout from './OrganizerLayout';
import './OrganizerDashboard.css';
import './OrganizerJudges.css';

function getTeamId(team) {
  return String(team._id || team.id || team.teamId || team.number || '');
}

function getJudgeCompletedTeamIds(judge, evaluationSessions = []) {
  const judgeId = String(judge?.id || '');
  if (!judgeId) return [];

  const completed = new Set();
  evaluationSessions.forEach((session) => {
    if (!session || String(session.judgeId) !== judgeId) return;
    if (session.status === 'COMPLETED') {
      completed.add(String(session.teamId));
    }
  });

  return [...completed];
}

function toUiJudge(apiJudge) {
  if (!apiJudge || typeof apiJudge !== 'object') return null;
  return {
    ...apiJudge,
    id: String(apiJudge._id || apiJudge.judgeId || apiJudge.id || ''),
    teamIds: Array.isArray(apiJudge.assignedTeamIds) ? apiJudge.assignedTeamIds.map(String) : [],
  };
}

function getApiErrorMessage(error, fallback) {
  const message = error?.response?.data?.error;
  if (typeof message === 'string' && message.trim()) return message;
  return fallback;
}

async function fetchJudges(eventId) {
  const response = await API.get(`/events/${encodeURIComponent(eventId)}/judges`);
  if (!response.data?.success || !Array.isArray(response.data?.data)) {
    throw new Error(response.data?.error || 'The judge list response was invalid.');
  }
  return response.data.data
    .map(toUiJudge)
    .filter((judge) => judge && String(judge.eventId) === String(eventId));
}

function JudgeModal({ onClose, onSave, existingJudge }) {
  const [name, setName] = useState(existingJudge?.name || '');
  const [email, setEmail] = useState(existingJudge?.email || '');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (isSaving) return;
    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanName || !cleanEmail) {
      setError('Enter the judge name and email address.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    setIsSaving(true);
    try {
      const result = await onSave({ id: existingJudge?.id, name: cleanName, email: cleanEmail });
      if (!result.ok) setError(result.error);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="judges-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (!isSaving && event.target === event.currentTarget) onClose();
    }}>
      <section className="judges-modal" role="dialog" aria-modal="true" aria-busy={isSaving} aria-labelledby="add-judge-title">
        <div className="judges-modal-header">
          <div>
            <p className="judges-eyebrow">JUDGE MANAGEMENT</p>
            <h2 id="add-judge-title">{existingJudge ? 'Edit Judge' : 'Add Judge'}</h2>
          </div>
          <button className="judges-close-button" type="button" onClick={onClose} disabled={isSaving} aria-label="Close judge form">×</button>
        </div>
        <form className="judges-form" onSubmit={submit}>
          <label className="judges-form-field">
            <span>Judge Name</span>
            <input autoFocus value={name} onChange={(event) => setName(event.target.value)} required maxLength="100" disabled={isSaving} />
          </label>
          <label className="judges-form-field">
            <span>Email</span>
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength="254" disabled={isSaving} />
          </label>
          {error && <p className="judges-form-error" role="alert">{error}</p>}
          <div className="judges-form-actions">
            <button className="judges-secondary-button" type="button" onClick={onClose} disabled={isSaving}>Cancel</button>
            <button className="judges-primary-button" type="submit" disabled={isSaving}>{isSaving ? 'Saving…' : existingJudge ? 'Save Changes' : 'Add Judge'}</button>
          </div>
        </form>
      </section>
    </div>
  );
}

function AssignTeamsModal({ judge, teams, teamsLoading, teamsLoadError, onClose, onSave }) {
  const [selectedIds, setSelectedIds] = useState([]);
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  if (!judge) return null;

  function toggleTeam(teamId) {
    setSelectedIds((current) => current.includes(teamId)
      ? current.filter((id) => id !== teamId)
      : [...current, teamId]);
  }

  async function save() {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const result = await onSave(judge.id, selectedIds);
      if (result.ok) onClose();
      else setError(result.error);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="judges-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (!isSaving && event.target === event.currentTarget) onClose();
    }}>
      <section className="judges-modal" role="dialog" aria-modal="true" aria-busy={isSaving} aria-labelledby="assign-teams-title">
        <div className="judges-modal-header">
          <div>
            <p className="judges-eyebrow">TEAM ASSIGNMENT</p>
            <h2 id="assign-teams-title">Assign Teams</h2>
            <p className="judges-modal-subtitle">Choose teams for {judge.name}.</p>
          </div>
          <button className="judges-close-button" type="button" onClick={onClose} disabled={isSaving} aria-label="Close team assignment">×</button>
        </div>
        <div className="judges-team-options">
          {teams.map((team) => {
            const teamId = getTeamId(team);
            return (
              <label className="judges-team-option" key={teamId}>
                <input
                  type="checkbox"
                  checked={judge.teamIds.includes(teamId) || selectedIds.includes(teamId)}
                  disabled={isSaving || teamsLoadError || judge.teamIds.includes(teamId)}
                  onChange={() => toggleTeam(teamId)}
                />
                <span><strong>{team.number} · {team.name}</strong><small>{team.project}</small></span>
              </label>
            );
          })}
          {teamsLoading
            ? <p className="judges-empty-message" role="status">Loading teams…</p>
            : teamsLoadError
              ? <p className="judges-form-error" role="alert">{teamsLoadError}</p>
            : teams.length === 0 && <p className="judges-empty-message">No teams are available for this event yet.</p>}
        </div>
        {error && <p className="judges-form-error" role="alert">{error}</p>}
        <div className="judges-form-actions">
          <button className="judges-secondary-button" type="button" onClick={onClose} disabled={isSaving}>Cancel</button>
          <button className="judges-primary-button" type="button" onClick={save} disabled={isSaving || teamsLoading || Boolean(teamsLoadError)}>{isSaving ? 'Saving…' : 'Save Assignment'}</button>
        </div>
      </section>
    </div>
  );
}

function JudgeDetailsModal({ judge, teams, eventId, evaluationSessions, onClose, onRemoveTeam }) {
  if (!judge) return null;
  const assignedTeams = judge.teamIds
    .map((id) => teams.find((team) => getTeamId(team) === id))
    .filter(Boolean);
  const completedIds = new Set(getJudgeCompletedTeamIds(judge, evaluationSessions));
  const completedTeams = assignedTeams.filter((team) => completedIds.has(getTeamId(team)));
  const pendingTeams = assignedTeams.filter((team) => !completedIds.has(getTeamId(team)));
  const progress = assignedTeams.length === 0 ? 0 : Math.round((completedTeams.length / assignedTeams.length) * 100);

  return (
    <div className="judges-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="judges-modal judges-details-modal" role="dialog" aria-modal="true" aria-labelledby="judge-details-title">
        <div className="judges-modal-header">
          <div>
            <p className="judges-eyebrow">JUDGE DETAILS</p>
            <h2 id="judge-details-title">{judge.name}</h2>
          </div>
          <button className="judges-close-button" type="button" onClick={onClose} aria-label="Close judge details">×</button>
        </div>
        <div className="judges-details">
          <div className="judges-details-person">
            <span className="judges-avatar judges-avatar-large">{judge.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase()}</span>
            <div><strong>{judge.name}</strong><span>{judge.email}</span></div>
          </div>
          <div className="judges-details-progress">
            <div><strong>Evaluation progress</strong><span>{completedTeams.length} / {assignedTeams.length} Completed</span></div>
            <div className="judges-progress-track" role="progressbar" aria-label={`${judge.name} evaluation progress`} aria-valuenow={progress} aria-valuemin="0" aria-valuemax="100">
              <span style={{ width: `${progress}%` }} />
            </div>
          </div>
          <section className="judges-detail-group">
            <h3>Assigned Teams <span>{assignedTeams.length}</span></h3>
            {assignedTeams.length > 0 ? (
              <ul>{assignedTeams.map((team) => {
                const teamId = getTeamId(team);
                const route = `/organizer/events/${eventId}/judges/${judge.id}/evaluation/${teamId}?mode=admin`;
                return (
                  <li key={teamId}>
                    <div>
                      <span>{team.number} · {team.name}</span>
                      <small>{completedIds.has(teamId) ? 'Completed' : 'Pending'}{team.members?.length ? ` · ${team.members.map((member) => member.name).join(', ')}` : ''}</small>
                    </div>
                    <button className="judges-view-button" type="button" onClick={() => onRemoveTeam(judge.id, teamId)}>Remove team</button>
                    <Link to={route} className="judges-assign-button" onClick={onClose}>Start Evaluation</Link>
                  </li>
                );
              })}</ul>
            ) : <p className="judges-empty-message">No teams assigned yet.</p>}
          </section>
          <div className="judges-detail-columns">
            <section className="judges-detail-group">
              <h3>Completed Evaluations <span>{completedTeams.length}</span></h3>
              {completedTeams.length > 0
                ? <ul>{completedTeams.map((team) => <li key={getTeamId(team)}>{team.number} · {team.name}</li>)}</ul>
                : <p className="judges-empty-message">No completed evaluations yet.</p>}
            </section>
            <section className="judges-detail-group">
              <h3>Pending Evaluations <span>{pendingTeams.length}</span></h3>
              {pendingTeams.length > 0
                ? <ul>{pendingTeams.map((team) => <li key={getTeamId(team)}>{team.number} · {team.name}</li>)}</ul>
                : <p className="judges-empty-message">No pending evaluations.</p>}
            </section>
          </div>
        </div>
      </section>
    </div>
  );
}

function OrganizerJudges() {
  const { eventId = 'default' } = useParams();
  return <OrganizerJudgesEvent key={eventId} eventId={eventId} />;
}

function OrganizerJudgesEvent({ eventId }) {
  const [teams, setTeams] = useState([]);
  const [teamsLoadError, setTeamsLoadError] = useState('');
  const [isLoadingTeams, setIsLoadingTeams] = useState(true);
  const [evaluationSessions, setEvaluationSessions] = useState([]);
  const [judges, setJudges] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [pageError, setPageError] = useState('');
  const [pageNotice, setPageNotice] = useState('');
  const [resendingJudgeId, setResendingJudgeId] = useState('');
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [editingJudge, setEditingJudge] = useState(null);
  const [assigningJudge, setAssigningJudge] = useState(null);
  const [selectedJudge, setSelectedJudge] = useState(null);
  const [isLoadingJudges, setIsLoadingJudges] = useState(true);
  useEffect(() => {
    let cancelled = false;
    setIsLoadingJudges(true);
    fetchJudges(eventId).then((loaded) => {
      if (!cancelled) setJudges(loaded);
    }).catch((error) => {
      if (!cancelled) {
        setJudges([]);
        setPageError(getApiErrorMessage(error, 'Unable to load judges for this event.'));
      }
    }).finally(() => {
      if (!cancelled) setIsLoadingJudges(false);
    });
    return () => { cancelled = true; };
  }, [eventId]);
  useEffect(() => {
    let cancelled = false;
    API.get(`/events/${encodeURIComponent(eventId)}/evaluations`)
      .then((response) => {
        if (!cancelled) {
          if (response.data?.success && Array.isArray(response.data?.data)) setEvaluationSessions(response.data.data);
          else setPageError(response.data?.error || 'Unable to load evaluation progress.');
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setEvaluationSessions([]);
          setPageError(getApiErrorMessage(error, 'Unable to load evaluation progress.'));
        }
      });
    return () => { cancelled = true; };
  }, [eventId]);
  useEffect(() => {
    let cancelled = false;
    async function loadTeams() {
      setIsLoadingTeams(true);
      setTeamsLoadError('');
      try {
        const response = await API.get(`/events/${encodeURIComponent(eventId)}/teams`);
        if (!response.data?.success || !Array.isArray(response.data?.data)) {
          throw new Error(response.data?.error || 'The team list response was invalid.');
        }
        const list = Array.isArray(response.data?.data) ? response.data.data : [];
        if (!cancelled) {
          setTeams(
            list.map((team) => ({
              ...team,
              id: String(team._id || team.teamId || team.id || ''),
              number: team.teamNumber,
              name: team.teamName,
            })).filter((team) => String(team.eventId) === String(eventId)),
          );
        }
      } catch (error) {
        if (!cancelled) {
          const message = getApiErrorMessage(error, 'Unable to load teams for this event.');
          setTeams([]);
          setTeamsLoadError(message);
          setPageError(message);
        }
      } finally {
        if (!cancelled) setIsLoadingTeams(false);
      }
    }
    loadTeams();
    return () => {
      cancelled = true;
    };
  }, [eventId]);
  const filteredJudges = judges.filter((judge) => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return true;
    return [judge.name, judge.email].some((value) => value.toLowerCase().includes(query));
  });

  async function addJudge(judge) {
    if (judges.some((existing) => existing.email.toLowerCase() === judge.email.toLowerCase())) {
      return { ok: false, error: 'A judge with this email address already exists.' };
    }
    try {
      const response = await API.post(`/events/${encodeURIComponent(eventId)}/judges`, {
        name: judge.name,
        email: judge.email.toLowerCase(),
      });
      const created = toUiJudge(response.data.data);
      setJudges((next) => [...next, created]);
      setIsAddOpen(false);
      setPageNotice(response.data.invitation?.accepted
        ? `Brevo accepted the invitation to ${created.email}; delivery is not yet confirmed.`
        : response.data.invitation?.message || 'Judge added. The invitation email could not be sent yet. Use Resend Invitation to try again.');
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getApiErrorMessage(error, 'Failed to add this judge.') };
    }
  }

  async function updateJudge(judgePayload) {
    const judge = judges.find((item) => item.id === judgePayload.id);
    if (!judge) return { ok: false, error: 'This judge could not be found.' };

    if (judges.some((existing) => (
      existing.id !== judgePayload.id && existing.email.toLowerCase() === judgePayload.email.toLowerCase()
    ))) {
      return { ok: false, error: 'A judge with this email address already exists.' };
    }

    try {
      const response = await API.put(`/judges/${encodeURIComponent(judgePayload.id)}`, {
        eventId,
        name: judgePayload.name,
        email: judgePayload.email.toLowerCase(),
      });
      const updated = toUiJudge(response.data.data);
      setJudges((next) => next.map((item) => item.id === judgePayload.id ? updated : item));
      setEditingJudge(null);
      if (response.data.invitation) {
        setPageNotice(response.data.invitation.accepted
          ? `Brevo accepted the updated invitation to ${updated.email}; delivery is not yet confirmed.`
          : response.data.invitation.message);
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getApiErrorMessage(error, 'Failed to save this judge.') };
    }
  }

  async function resendInvitation(judgeId) {
    setResendingJudgeId(judgeId);
    setPageError('');
    setPageNotice('');
    try {
      const response = await API.post(`/judges/${encodeURIComponent(judgeId)}/invitation/resend`, null, { params: { eventId } });
      const updated = toUiJudge(response.data.data);
      setJudges((current) => current.map((judge) => judge.id === judgeId ? updated : judge));
      setPageNotice(response.data.invitation?.accepted
        ? `Brevo accepted the invitation to ${updated.email}; delivery is not yet confirmed. The previous link is now invalid.`
        : response.data.invitation?.message || 'The invitation could not be sent. Please try again.');
    } catch (error) {
      setPageError(getApiErrorMessage(error, 'Failed to resend the invitation.'));
    } finally {
      setResendingJudgeId('');
    }
  }

  async function deleteJudge(judgeId) {
    const judge = judges.find((item) => item.id === judgeId);
    if (!judge) return { ok: false, error: 'This judge could not be found.' };
    const confirmed = window.confirm(`Delete ${judge.name}? This removes the judge and their assignment record.`);
    if (!confirmed) return { ok: false, error: 'Judge deletion cancelled.' };

    try {
      await API.delete(`/judges/${encodeURIComponent(judgeId)}`, { params: { eventId } });
      setJudges((next) => next.filter((item) => item.id !== judgeId));
      setSelectedJudge(null);
      setAssigningJudge(null);
      setEditingJudge(null);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: getApiErrorMessage(error, 'Failed to delete this judge.') };
    }
  }

  async function assignTeams(judgeId, teamIds) {
    const judge = judges.find((item) => item.id === judgeId);
    if (!judge) return { ok: false, error: 'This judge could not be found.' };
    const additions = [...new Set(teamIds)].filter((id) => teams.some((team) => getTeamId(team) === id) && !judge.teamIds.includes(id));
    if (!additions.length) return { ok: false, error: 'Select at least one new team.' };
    let committed = 0;
    try {
      for (const teamId of additions) {
        await API.post(`/judges/${encodeURIComponent(judgeId)}/teams/${encodeURIComponent(teamId)}`, null, { params: { eventId } });
        committed += 1;
      }
    } catch (error) {
      const originalMessage = getApiErrorMessage(error, 'Failed to assign teams to this judge.');
      if (committed > 0) {
        try {
          const refreshedJudges = await fetchJudges(eventId);
          setJudges(refreshedJudges);
          setAssigningJudge(refreshedJudges.find((item) => item.id === judgeId) || judge);
        } catch (refreshError) {
          const message = `Assignment partially completed: ${committed} team${committed === 1 ? '' : 's'} were saved, but the judge list could not be refreshed. Reload before retrying. ${getApiErrorMessage(refreshError, '')}`;
          setPageError(message);
          return { ok: false, error: message };
        }
        const message = `Assignment partially completed: ${committed} team${committed === 1 ? '' : 's'} were saved before an error: ${originalMessage}`;
        setPageError(message);
        return { ok: false, error: message };
      }
      setPageError(originalMessage);
      return { ok: false, error: originalMessage };
    }

    try {
      setJudges(await fetchJudges(eventId));
    } catch (error) {
      const message = `Teams were assigned, but the judge list could not be refreshed. Reload before retrying. ${getApiErrorMessage(error, '')}`;
      setPageError(message);
      return { ok: false, error: message };
    }
    setAssigningJudge(null);
    setPageError('');
    return { ok: true };
  }

  async function removeTeamAssignment(judgeId, teamId) {
    try {
      const response = await API.delete(`/judges/${encodeURIComponent(judgeId)}/teams/${encodeURIComponent(teamId)}`, { params: { eventId } });
      const updated = toUiJudge(response.data.data);
      setJudges((current) => current.map((judge) => judge.id === judgeId ? updated : judge));
      setSelectedJudge(updated);
      setPageError('');
    } catch (error) {
      setPageError(getApiErrorMessage(error, 'Failed to remove this team assignment.'));
    }
  }

  const totalAssigned = judges.reduce((total, judge) => total + judge.teamIds.length, 0);
  const uniqueAssignedTeams = new Set(judges.flatMap((judge) => judge.teamIds)).size;
  const completedCount = judges.reduce((total, judge) => (
    total + getJudgeCompletedTeamIds(judge, evaluationSessions).filter((id) => judge.teamIds.includes(id)).length
  ), 0);
  const pendingCount = totalAssigned - completedCount;

  return (
    <OrganizerLayout
      activeKey="judges"
      eventId={eventId}
      wrapperClassName="judges-dashboard"
      contentClassName="dashboard-content judges-content"
      searchPlaceholder="Search judges..."
      searchValue={searchQuery}
      onSearchChange={(event) => setSearchQuery(event.target.value)}
      searchAriaLabel="Search judges"
      userName="Admin"
      userRole="Organizer"
      userInitial="A"
    >
      <div className="judges-page-heading">
            <div>
              <p className="judges-context">Event {eventId}</p>
              <h1>Judge Management</h1>
              <p>Manage judges, team assignments, and evaluation progress.</p>
            </div>
            <button className="judges-primary-button" type="button" onClick={() => setIsAddOpen(true)} disabled={isLoadingJudges}>
              <span aria-hidden="true">+</span> Add Judge
            </button>
          </div>

          {pageError && <p className="judges-alert" role="alert">{pageError}</p>}
          {pageNotice && <p className="judges-invitation-notice" role="status">{pageNotice}</p>}

          <section className="judges-summary" aria-label="Judge overview">
            <article className="judges-summary-card">
              <span className="judges-summary-icon judges-icon-blue" aria-hidden="true">♙</span>
              <div><span>Total Judges</span><strong>{judges.length}</strong></div>
            </article>
            <article className="judges-summary-card">
              <span className="judges-summary-icon judges-icon-violet" aria-hidden="true">♧</span>
              <div><span>Teams Assigned</span><strong>{uniqueAssignedTeams}</strong></div>
            </article>
            <article className="judges-summary-card">
              <span className="judges-summary-icon judges-icon-green" aria-hidden="true">✓</span>
              <div><span>Evaluations Completed</span><strong>{completedCount}</strong></div>
            </article>
            <article className="judges-summary-card">
              <span className="judges-summary-icon judges-icon-amber" aria-hidden="true">◷</span>
              <div><span>Evaluations Pending</span><strong>{pendingCount}</strong></div>
            </article>
          </section>

          <section className="judges-table-card" aria-label="Judges">
            <div className="judges-table-heading">
              <div><h2>Judges</h2><p>Judge assignments and evaluation status</p></div>
              <span>{judges.length} {judges.length === 1 ? 'judge' : 'judges'}</span>
            </div>
            <div className="judges-table-scroll">
              <table className="judges-table">
                <thead>
                  <tr>
                    <th>Judge</th><th>Email</th><th>Assigned Teams</th><th>Progress</th><th>Status</th><th>Invitation</th><th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredJudges.map((judge) => {
                    const assignedCount = judge.teamIds.length;
                    const completedTeamIds = getJudgeCompletedTeamIds(judge, evaluationSessions);
                    const completed = completedTeamIds.filter((id) => judge.teamIds.includes(id)).length;
                    const progress = assignedCount === 0 ? 0 : Math.round((completed / assignedCount) * 100);
                    return (
                      <tr key={judge.id}>
                        <td>
                          <div className="judges-person-cell">
                            <span className="judges-avatar">{judge.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase()}</span>
                            <strong>{judge.name}</strong>
                          </div>
                        </td>
                        <td className="judges-email-cell">{judge.email}</td>
                        <td><strong>{assignedCount}</strong> {assignedCount === 1 ? 'team' : 'teams'}<small className="judges-assigned-list">{judge.teamIds.map((id) => teams.find((team) => getTeamId(team) === id)).filter(Boolean).map((team) => `${team.number} · ${team.name}`).join(', ') || 'None yet'}</small></td>
                        <td className="judges-progress-cell">
                          <div className="judges-progress-copy"><strong>{completed} / {assignedCount}</strong><span>Completed</span></div>
                          <div className="judges-progress-track" role="progressbar" aria-label={`${judge.name} progress`} aria-valuenow={progress} aria-valuemin="0" aria-valuemax="100">
                            <span style={{ width: `${progress}%` }} />
                          </div>
                        </td>
                        <td><span className={`judges-status judges-status-${assignedCount > 0 ? 'active' : 'pending'}`}>{assignedCount > 0 ? 'Active' : 'Pending'}</span></td>
                        <td><span className={`invitation-status invitation-status-${judge.invitationStatus || 'none'}`}>{judge.invitationStatus ? judge.invitationStatus[0].toUpperCase() + judge.invitationStatus.slice(1) : 'Not invited'}</span></td>
                        <td>
                          <div className="judges-row-actions">
                            <button className="judges-view-button" type="button" onClick={() => setSelectedJudge(judge)}>View Details</button>
                            <button className="judges-assign-button" type="button" onClick={() => setAssigningJudge(judge)}>Assign Teams</button>
                            {(!judge.invitationStatus || judge.invitationStatus === 'accepted')
                              ? <Link className="judges-assign-button" to={`/judge/${eventId}/${judge.id}`}>Open Dashboard</Link>
                              : <span className="judges-invitation-required">Accept invitation first</span>}
                            {judge.invitationStatus !== 'accepted' && <button className="judges-view-button" type="button" onClick={() => resendInvitation(judge.id)} disabled={resendingJudgeId === judge.id}>{resendingJudgeId === judge.id ? 'Sending...' : 'Resend Invitation'}</button>}
                            <button className="judges-view-button" type="button" onClick={() => setEditingJudge(judge)}>Edit</button>
                            <button className="judges-assign-button" type="button" onClick={() => deleteJudge(judge.id)}>Delete</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredJudges.length === 0 && (
                    <tr><td className="judges-empty-cell" colSpan="7">{isLoadingJudges ? 'Loading judges…' : judges.length === 0 ? 'No judges added yet. Add a judge to get started.' : 'No judges match the current search.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

      {isAddOpen && <JudgeModal onClose={() => setIsAddOpen(false)} onSave={addJudge} />}
      {editingJudge && <JudgeModal onClose={() => setEditingJudge(null)} onSave={updateJudge} existingJudge={editingJudge} />}
      {assigningJudge && (
        <AssignTeamsModal
          judge={assigningJudge}
          teams={teams}
          teamsLoading={isLoadingTeams}
          teamsLoadError={teamsLoadError}
          onClose={() => setAssigningJudge(null)}
          onSave={assignTeams}
        />
      )}
      <JudgeDetailsModal
        judge={selectedJudge}
        teams={teams}
        eventId={eventId}
        evaluationSessions={evaluationSessions}
        onClose={() => setSelectedJudge(null)}
        onRemoveTeam={removeTeamAssignment}
      />
    </OrganizerLayout>
  );
}

export default OrganizerJudges;
