const mongoose = require('mongoose');
const Event = require('../models/Event');
const Judge = require('../models/Judge');
const Team = require('../models/Team');
const EvaluationConfiguration = require('../models/EvaluationConfiguration');
const { validateDynamicEvaluationSubmission } = require('./dynamicEvaluationSchema');

function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

const MODEL_FIELDS = {
  'criteria-based': ['criteriaBased'],
  'open-holistic': ['openHolistic'],
  'remote-async': ['remoteAsync'],
  'live-demo': ['liveDemo'],
  'ranking-voting': ['rankingVoting'],
  'custom': ['custom'],
};

const EMPTY_MODELS = Object.keys(MODEL_FIELDS);
const MAX_CONFIG_FIELDS = 100;
const MAX_SCORE = 10000;
const MAX_LABEL_LENGTH = 150;

function normalizeCriteriaArray(value = []) {
  const array = Array.isArray(value) ? value : [];
  return array
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      name: typeof item.name === 'string' ? item.name.trim() : '',
      description: typeof item.description === 'string' ? item.description.trim() : '',
      maxMarks: Number(item.maxMarks),
      weight: Number(item.weight),
    }));
}

function validateCriteria(criteria, required = true) {
  if (required && criteria.length === 0) return 'Add at least one criterion.';
  if (criteria.length > MAX_CONFIG_FIELDS) return `Use no more than ${MAX_CONFIG_FIELDS} criteria.`;
  const names = new Set();
  for (const criterion of criteria) {
    const name = criterion.name.trim();
    const key = name.toLocaleLowerCase();
    if (!name) return 'Every criterion needs a name.';
    if (name.length > MAX_LABEL_LENGTH) return `Criterion names must be ${MAX_LABEL_LENGTH} characters or fewer.`;
    if (names.has(key)) return 'Criterion names must be unique.';
    names.add(key);
    if (!Number.isFinite(criterion.maxMarks) || criterion.maxMarks <= 0 || criterion.maxMarks > MAX_SCORE) return `Maximum marks must be greater than zero and no more than ${MAX_SCORE} for "${name}".`;
    if (!Number.isFinite(criterion.weight) || criterion.weight < 0 || criterion.weight > 100) return `Weight must be between zero and 100 for "${name}".`;
    if (criterion.description.length > 1000) return `Descriptions must be 1000 characters or fewer for "${name}".`;
  }
  if (criteria.length > 0) {
    const totalWeight = criteria.reduce((sum, criterion) => sum + criterion.weight, 0);
    if (Math.abs(totalWeight - 100) > 0.01) return `Total weight must equal 100%. Current total: ${totalWeight}.`;
  }
  return '';
}

function normalizeMaterialsArray(value = []) {
  const array = Array.isArray(value) ? value : [];
  return array
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      label: typeof item.label === 'string' ? item.label.trim() : '',
      url: typeof item.url === 'string' ? item.url.trim() : '',
    }));
}

function normalizeCustomFieldsArray(value = []) {
  const array = Array.isArray(value) ? value : [];
  return array
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      type: typeof item.type === 'string' ? item.type : 'criteria',
      label: typeof item.label === 'string' ? item.label.trim() : '',
      required: Boolean(item.required),
    }));
}

function validateObjectArray(value, label, maxItems = MAX_CONFIG_FIELDS) {
  if (value == null) return '';
  if (!Array.isArray(value)) return `${label} must be a list.`;
  if (value.length > maxItems) return `${label} may contain no more than ${maxItems} items.`;
  if (value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
    return `Every ${label.toLowerCase()} entry must be an object.`;
  }
  return '';
}

function isEmpty(value) {
  if (value == null) return true;
  if (typeof value === 'boolean') return !value;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return !value;
}

function buildEmptyModelPayload(model) {
  const payload = {};
  MODEL_FIELDS[model].forEach((field) => {
    payload[field] = {};
  });
  return payload;
}

function validateModelConfig(model, payload = {}) {
  const errors = {};
  const result = {
    errors,
    criteriaBased: [],
    remoteAsync: [],
    liveDemo: [],
    custom: [],
  };

  if (!EMPTY_MODELS.includes(model)) {
    return result;
  }

  switch (model) {
    case 'criteria-based': {
      const source = payload.criteriaBased?.criteria;
      const criteria = normalizeCriteriaArray(source);
      const criteriaError = validateObjectArray(source, 'Criteria')
        || validateCriteria(criteria, !payload.dynamicSchema);
      if (criteriaError) errors.criteriaBased = criteriaError;
      result.criteriaBased = criteria;
      break;
    }
    case 'open-holistic': {
      const min = Number(payload.openHolistic?.scoreMin);
      const max = Number(payload.openHolistic?.scoreMax);
      if (!Number.isFinite(min) || min < 0 || min > MAX_SCORE) {
        errors.openHolistic = 'Please provide a valid minimum score.';
      }
      if (!Number.isFinite(max) || max < 1 || max > MAX_SCORE) {
        errors.openHolistic = 'Please provide a valid maximum score.';
      } else if (Number.isFinite(min) && min >= max) {
        errors.openHolistic = 'Maximum score must be higher than the minimum score.';
      }
      if (typeof payload.openHolistic?.githubReview !== 'boolean') {
        errors.openHolistic = 'GitHub review toggle is required.';
      } else if (typeof payload.openHolistic?.projectReview !== 'boolean') {
        errors.openHolistic = 'Project review toggle is required.';
      } else if (typeof payload.openHolistic?.overallFeedback !== 'boolean') {
        errors.openHolistic = 'Overall feedback toggle is required.';
      }
      break;
    }
    case 'remote-async': {
      const source = payload.remoteAsync?.materials;
      const materials = normalizeMaterialsArray(source);
      const materialsError = validateObjectArray(source, 'Materials')
        || materials.some((material) => !material.label || material.label.length > MAX_LABEL_LENGTH || material.url.length > 2048);
      if (materialsError) {
        errors.remoteAsync = 'Materials need labels of at most 150 characters and links of at most 2048 characters.';
      } else if (materials.length === 0) {
        errors.remoteAsync = 'Add at least one required material (GitHub, demo video, documentation, project description, or other links).';
      }
      result.remoteAsync = materials;
      break;
    }
    case 'live-demo': {
      const source = payload.liveDemo?.criteria;
      const criteria = normalizeCriteriaArray(source);
      const hasCriteria = criteria.length > 0;
      const criteriaInputError = validateObjectArray(source, 'Criteria');
      const toggles = ['demoEvaluation', 'presentationEvaluation', 'judgeQuestions', 'overallScoreFeedback'];
      const invalidToggle = toggles.some((key) => payload.liveDemo?.[key] != null && typeof payload.liveDemo[key] !== 'boolean');
      const anyToggle = Boolean(
        payload.liveDemo?.demoEvaluation ||
          payload.liveDemo?.presentationEvaluation ||
          payload.liveDemo?.judgeQuestions ||
          payload.liveDemo?.overallScoreFeedback
      );
      if (criteriaInputError) {
        errors.liveDemo = criteriaInputError;
      } else if (invalidToggle) {
        errors.liveDemo = 'Live demo evaluation toggles must be booleans.';
      } else if (!anyToggle && !hasCriteria) {
        errors.liveDemo = 'Add at least one component: demo, presentation, judge questions, overall score/feedback, or criteria.';
      } else if (hasCriteria) {
        const criteriaError = validateCriteria(criteria, false);
        if (criteriaError) errors.liveDemo = criteriaError;
      }
      result.liveDemo = criteria;
      break;
    }
    case 'ranking-voting': {
      if (typeof payload.rankingVoting?.ranking !== 'boolean') {
        errors.rankingVoting = 'Ranking toggle is required.';
      }
      if (typeof payload.rankingVoting?.comments !== 'boolean') {
        errors.rankingVoting = 'Comments toggle is required.';
      }
      if (!['total', 'average', 'points', 'composite'].includes(payload.rankingVoting?.rankCalculation)) {
        errors.rankingVoting = 'Please select a valid rank calculation method.';
      }
      if (payload.rankingVoting?.ranking === false && payload.rankingVoting?.comments === false) {
        errors.rankingVoting = 'Enable ranking, comments, or both.';
      }
      break;
    }
    case 'custom': {
      const source = payload.custom?.fields;
      const fields = normalizeCustomFieldsArray(source);
      const fieldsError = validateObjectArray(source, 'Custom fields');
      if (fieldsError) {
        errors.custom = fieldsError;
      } else if (fields.some((field, index) => source[index]?.required != null && typeof source[index].required !== 'boolean')) {
        errors.custom = 'Custom field required values must be booleans.';
      } else if (fields.length === 0 && !payload.dynamicSchema) {
        errors.custom = 'Add at least one custom field.';
      } else if (fields.some((field) => !field.label || field.label.length > MAX_LABEL_LENGTH)) {
        errors.custom = 'Every custom field needs a label of at most 150 characters.';
      } else if (fields.some((field) => !['criteria', 'marks', 'weight', 'question', 'material', 'feedback'].includes(field.type))) {
        errors.custom = 'Choose a valid custom field type.';
      }
      result.custom = fields;
      break;
    }
    default:
      break;
  }

  return result;
}

function validateBuiltInEvaluationSubmission(configuration, payload) {
  const errors = {};
  const model = configuration?.model;
  if (!model || !MODEL_FIELDS[model]) return errors;

  const scores = payload.scores && typeof payload.scores === 'object' && !Array.isArray(payload.scores)
    ? payload.scores
    : {};
  const textAnswers = payload.textAnswers && typeof payload.textAnswers === 'object' && !Array.isArray(payload.textAnswers)
    ? payload.textAnswers
    : {};
  const flags = payload.flags && typeof payload.flags === 'object' && !Array.isArray(payload.flags)
    ? payload.flags
    : {};
  const completed = payload.status === 'COMPLETED';

  function addError(key, message) {
    errors[key] = errors[key] ? `${errors[key]} ${message}` : message;
  }

  function validateScore(key, label, max, { min = 0, required = false, integer = false } = {}) {
    const raw = scores[key];
    const empty = raw == null || (typeof raw === 'string' && !raw.trim());
    if (empty) {
      if (completed && required) addError('scores', `${label} is required.`);
      return;
    }
    const value = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : Number.NaN;
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      addError('scores', `${label} must be ${integer ? 'a whole number ' : ''}between ${min} and ${max}.`);
    }
  }

  function validateText(key, label, required) {
    const value = key === 'feedback' ? payload.feedback : textAnswers[key];
    const text = typeof value === 'string' ? value.trim() : '';
    const errorKey = key === 'feedback' ? 'feedback' : 'textAnswers';
    if (completed && required && !text) addError(errorKey, `${label} is required.`);
    else if (value != null && (typeof value !== 'string' || value.length > 4000)) {
      addError(errorKey, `${label} must be text under 4000 characters.`);
    }
  }

  function validateFlag(key, label, required) {
    const value = flags[key];
    if (completed && required && value !== true) addError('flags', `${label} must be reviewed.`);
    else if (value != null && typeof value !== 'boolean') addError('flags', `${label} must be a boolean.`);
  }

  function validateCriteria(criteria) {
    for (let index = 0; index < criteria.length; index += 1) {
      const criterion = criteria[index];
      const key = String(criterion.id || criterion._id || criterion.name || `criterion-${index}`);
      validateScore(key, criterion.name || `Criterion ${index + 1}`, Number(criterion.maxMarks), { required: true });
    }
  }

  switch (model) {
    case 'criteria-based':
      validateCriteria(configuration.criteriaBased?.criteria || []);
      validateText('feedback', 'Overall feedback', true);
      break;
    case 'open-holistic': {
      const config = configuration.openHolistic || {};
      validateScore('overall', 'Overall score', Number(config.scoreMax ?? 100), {
        min: Number(config.scoreMin ?? 0),
        required: true,
      });
      if (config.githubReview !== false) validateFlag('githubReviewed', 'GitHub review', true);
      if (config.projectReview !== false) validateFlag('projectReviewed', 'Project review', true);
      validateText('feedback', 'Overall feedback', config.overallFeedback !== false);
      break;
    }
    case 'remote-async': {
      const materials = configuration.remoteAsync?.materials || [];
      materials.forEach((material, index) => validateFlag(`material-${index}`, material.label || `Material ${index + 1}`, true));
      validateScore('overall', 'Review score', 100, { required: true });
      validateText('feedback', 'Review feedback', true);
      break;
    }
    case 'live-demo': {
      const config = configuration.liveDemo || {};
      if (config.demoEvaluation !== false) validateScore('demo', 'Demo score', 100, { required: true });
      if (config.presentationEvaluation !== false) validateScore('presentation', 'Presentation score', 100, { required: true });
      if (config.judgeQuestions !== false) validateText('questions', 'Judge questions', true);
      validateCriteria(config.criteria || []);
      validateText('feedback', 'Overall feedback', config.overallScoreFeedback !== false);
      break;
    }
    case 'ranking-voting': {
      const config = configuration.rankingVoting || {};
      if (config.ranking !== false) validateScore('rank', 'Team rank', MAX_SCORE, { min: 1, required: true, integer: true });
      validateText('feedback', 'Comment', config.comments !== false);
      break;
    }
    case 'custom':
      (configuration.custom?.fields || []).forEach((field, index) => {
        const key = `field-${index}`;
        if (field.type === 'material') validateFlag(key, field.label || `Field ${index + 1}`, field.required !== false);
        else if (field.type === 'question' || field.type === 'feedback') validateText(key, field.label || `Field ${index + 1}`, field.required !== false);
        else validateScore(key, field.label || `Field ${index + 1}`, 100, { required: field.required !== false });
      });
      break;
    default:
      break;
  }

  return errors;
}

function calculateEvaluationTotals(configuration, scores = {}) {
  if (!configuration?.model || !MODEL_FIELDS[configuration.model]) return null;
  const criteria = configuration.model === 'criteria-based'
    ? configuration.criteriaBased?.criteria || []
    : configuration.model === 'live-demo'
      ? configuration.liveDemo?.criteria || []
      : [];
  return criteria.reduce((totals, criterion, index) => {
    const key = String(criterion.id || criterion._id || criterion.name || `criterion-${index}`);
    const score = Number(scores[key] || 0);
    const maxMarks = Number(criterion.maxMarks);
    const weight = Number(criterion.weight);
    if (Number.isFinite(score)) totals.totalScore += score;
    if (Number.isFinite(score) && Number.isFinite(maxMarks) && maxMarks > 0 && Number.isFinite(weight)) {
      totals.weightedScore += (score / maxMarks) * weight;
    }
    return totals;
  }, { totalScore: 0, weightedScore: 0 });
}

async function validateEvaluationSubmission(payload = {}) {
  const errors = {};
  const eventId = typeof payload.eventId === 'string' ? payload.eventId.trim() : '';
  const judgeId = typeof payload.judgeId === 'string' ? payload.judgeId.trim() : '';
  const teamId = typeof payload.teamId === 'string' ? payload.teamId.trim() : '';
  const normalized = { eventId, judgeId, teamId };

  if (!eventId || !isValidObjectId(eventId)) errors.eventId = 'A valid eventId is required.';
  if (!judgeId || !isValidObjectId(judgeId)) errors.judgeId = 'A valid judgeId is required.';
  if (!teamId || !isValidObjectId(teamId)) errors.teamId = 'A valid teamId is required.';

  if (Object.keys(errors).length > 0) return { errors, normalized };

  const [event, judge, team, evaluationConfiguration] = await Promise.all([
    Event.findById(eventId).lean(),
    Judge.findById(judgeId).lean(),
    Team.findById(teamId).lean(),
    EvaluationConfiguration.findOne({ eventId })
      .select('eventId model criteriaBased openHolistic remoteAsync liveDemo rankingVoting custom dynamicSchema')
      .lean(),
  ]);

  if (!event) errors.eventId = 'Event not found.';
  if (!judge) errors.judgeId = 'Judge not found.';
  if (!team) errors.teamId = 'Team not found.';
  if (event && !evaluationConfiguration) {
    errors.evaluationConfig = 'Evaluation configuration not found for this event.';
  }
  if (evaluationConfiguration?.model && !MODEL_FIELDS[evaluationConfiguration.model]) {
    errors.evaluationConfig = 'The saved evaluation model is invalid.';
  }

  if (event && judge && String(judge.eventId) !== String(event._id)) {
    errors.judgeId = 'Judge does not belong to this event.';
  }
  if (judge?.invitationStatus && judge.invitationStatus !== 'accepted') {
    errors.judgeId = 'This judge must accept the email invitation before submitting evaluations.';
  }
  if (event && team && String(team.eventId) !== String(event._id)) {
    errors.teamId = 'Team does not belong to this event.';
  }

  if (judge && team) {
    const isAssignedByJudge = Array.isArray(judge.assignedTeamIds)
      ? judge.assignedTeamIds.some((id) => String(id) === String(team._id))
      : false;
    if (!isAssignedByJudge) {
      errors.teamId = 'This team is not assigned to the judge.';
    }
  }

  if (evaluationConfiguration) {
    Object.assign(errors, validateBuiltInEvaluationSubmission(evaluationConfiguration, payload));
  }

  if (evaluationConfiguration?.dynamicSchema) {
    const schemaErrors = validateDynamicEvaluationSubmission(evaluationConfiguration.dynamicSchema, payload, { requireRequired: payload.status === 'COMPLETED' });
    if (schemaErrors.length) errors.dynamicSchema = schemaErrors;
  }

  return {
    errors,
    normalized,
    totals: calculateEvaluationTotals(evaluationConfiguration, payload.scores),
  };
}

module.exports = {
  EMPTY_MODELS,
  MODEL_FIELDS,
  buildEmptyModelPayload,
  validateModelConfig,
  normalizeCriteriaArray,
  validateCriteria,
  normalizeMaterialsArray,
  normalizeCustomFieldsArray,
  validateBuiltInEvaluationSubmission,
  calculateEvaluationTotals,
  validateEvaluationSubmission,
};
