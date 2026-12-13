
import { useMemo, useState } from 'react';
import { api as API } from '../auth/api';
import DynamicEvaluationFields from '../components/DynamicEvaluationFields';
import './EvaluationAiBuilder.css';

import { mergeEvaluationSchemas } from '../data/evaluationSchemaMerge';

const FIELD_TYPES = [
  'score',
  'boolean',
  'text',
  'question',
  'feedback',
  'single_select',
  'multi_select',
  'group',
];

const idFor = () =>
  `field_${globalThis.crypto?.randomUUID?.().replaceAll('-', '') || Date.now()}`;

function collectDraftLabels(schema) {
  const labels = [];
  function visit(fields) {
    for (const field of fields || []) {
      if (typeof field.label === 'string' && field.label.trim()) {
        labels.push(field.label.trim().slice(0, 150));
      }
      if (field.type === 'group') visit(field.children);
    }
  }

  for (const section of schema?.sections || []) {
    if (typeof section.name === 'string' && section.name.trim()) {
      labels.push(section.name.trim().slice(0, 150));
    }
    visit(section.fields);
  }
  return labels.slice(0, 120);
}

function updateFieldTree(fields, id, update) {
  return fields.map((field) =>
    field.id === id
      ? update(field)
      : field.type === 'group'
        ? {
            ...field,
            children: updateFieldTree(field.children || [], id, update),
          }
        : field
  );
}

function removeFieldTree(fields, id) {
  return fields
    .filter((field) => field.id !== id)
    .map((field) =>
      field.type === 'group'
        ? {
            ...field,
            children: removeFieldTree(field.children || [], id),
          }
        : field
    );
}

function FieldEditor({ field, onChange, onRemove, onMove, readOnly }) {
  return (
    <article className="ai-schema-field">
      <div className="ai-schema-field-heading">
        <strong>{field.label || 'New field'}</strong>

        <div>
          <button
            type="button"
            onClick={() => onMove(-1)}
            aria-label="Move field up"
            disabled={readOnly}
          >
            Up
          </button>

          <button
            type="button"
            onClick={() => onMove(1)}
            aria-label="Move field down"
            disabled={readOnly}
          >
            Down
          </button>

          <button
            type="button"
            onClick={onRemove}
            aria-label="Remove field"
            disabled={readOnly}
          >
            Remove
          </button>
        </div>
      </div>

      <div className="ai-schema-edit-grid">
        <label>
          Label
          <input
            value={field.label || ''}
            onChange={(event) =>
              onChange({ ...field, label: event.target.value })
            }
            maxLength={150}
          />
        </label>

        <label>
          Field type
          <select
            value={field.type}
            onChange={(event) => {
              const type = event.target.value;

              onChange({
                ...field,
                type,
                required: type === 'group' ? false : field.required,
                options: ['single_select', 'multi_select'].includes(type)
                  ? field.options || ['Option 1', 'Option 2']
                  : undefined,
                children:
                  type === 'group'
                    ? field.children?.length
                      ? field.children
                      : [
                          {
                            id: idFor(),
                            type: 'text',
                            label: 'Details',
                            description: '',
                            rationale: '',
                            required: false,
                          },
                        ]
                    : undefined,
                maxMarks:
                  type === 'score' ? field.maxMarks || 10 : undefined,
                weight:
                  type === 'score' ? field.weight ?? 0 : undefined,
              });
            }}
          >
            {FIELD_TYPES.map((type) => (
              <option key={type} value={type}>
                {type.replace('_', ' ')}
              </option>
            ))}
          </select>
        </label>

        <label className="ai-schema-edit-wide">
          Description
          <textarea
            value={field.description || ''}
            onChange={(event) =>
              onChange({ ...field, description: event.target.value })
            }
            maxLength={1000}
            rows={2}
          />
        </label>

        <label className="ai-schema-edit-wide">
          Organizer rationale
          <textarea
            value={field.rationale || ''}
            onChange={(event) =>
              onChange({ ...field, rationale: event.target.value })
            }
            maxLength={400}
            rows={2}
          />
        </label>

        {field.type !== 'group' && (
          <label className="ai-schema-required">
            <input
              type="checkbox"
              checked={Boolean(field.required)}
              onChange={(event) =>
                onChange({ ...field, required: event.target.checked })
              }
            />
            Required
          </label>
        )}

        {field.type === 'score' && (
          <>
            <label>
              Maximum marks
              <input
                type="number"
                min="0.01"
                max="10000"
                step="any"
                value={field.maxMarks ?? ''}
                onChange={(event) =>
                  onChange({
                    ...field,
                    maxMarks: Number(event.target.value),
                  })
                }
              />
            </label>

            <label>
              Rubric weight (%)
              <input
                type="number"
                min="0"
                max="100"
                step="any"
                value={field.weight ?? ''}
                onChange={(event) =>
                  onChange({
                    ...field,
                    weight: Number(event.target.value),
                  })
                }
              />
            </label>
          </>
        )}

        {['single_select', 'multi_select'].includes(field.type) && (
          <label className="ai-schema-edit-wide">
            Options (one per line)
            <textarea
              rows={3}
              value={(field.options || []).join('\n')}
              onChange={(event) =>
                onChange({
                  ...field,
                  options: event.target.value
                    .split('\n')
                    .map((option) => option.trim())
                    .filter(Boolean),
                })
              }
            />
          </label>
        )}
      </div>

      {field.rationale && (
        <p className="ai-schema-rationale">
          <strong>Why:</strong> {field.rationale}
        </p>
      )}

      {field.type === 'group' && (
        <div className="ai-schema-children">
          {(field.children || []).map((child, index) => (
            <FieldEditor
              key={child.id}
              field={child}
              readOnly={readOnly}
              onChange={(value) =>
                onChange({
                  ...field,
                  children: updateFieldTree(
                    field.children || [],
                    child.id,
                    () => value
                  ),
                })
              }
              onRemove={() =>
                onChange({
                  ...field,
                  children: removeFieldTree(
                    field.children || [],
                    child.id
                  ),
                })
              }
              onMove={(direction) => {
                const children = [...(field.children || [])];
                const target = index + direction;

                if (target >= 0 && target < children.length) {
                  [children[index], children[target]] = [
                    children[target],
                    children[index],
                  ];
                }

                onChange({ ...field, children });
              }}
            />
          ))}

          <button
            type="button"
            className="ai-builder-add-field"
            onClick={() =>
              onChange({
                ...field,
                children: [
                  ...(field.children || []),
                  {
                    id: idFor(),
                    type: 'text',
                    label: 'New detail',
                    description: '',
                    rationale: '',
                    required: false,
                  },
                ],
              })
            }
          >
            + Add sub-field
          </button>
        </div>
      )}
    </article>
  );
}

function moveItem(list, index, direction) {
  const next = [...list];
  const target = index + direction;

  if (target >= 0 && target < next.length) {
    [next[index], next[target]] = [next[target], next[index]];
  }

  return next;
}

function requestErrorMessage(error, fallback) {
  const payload = error?.response?.data;
  const details = payload?.details;

  return [
    payload?.error || error?.message || fallback,
    ...(Array.isArray(details) ? details.slice(0, 3) : []),
  ].join(' ');
}

export default function EvaluationAiBuilder({
  eventId,
  event,
  model,
  existingCriteria = [],
  retainedCriteria = [],
  value,
  onApply,
}) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [requireEvidenceQuestions, setRequireEvidenceQuestions] = useState(false);
  const [schema, setSchema] = useState(null);
  const [baseSchema, setBaseSchema] = useState(null);
  const [weightsRebalanced, setWeightsRebalanced] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [error, setError] = useState('');

  const scoreFields = useMemo(() => {
    const result = [];

    const visit = (fields) =>
      (fields || []).forEach((field) => {
        if (field.type === 'score') result.push(field);

        if (field.type === 'group') {
          visit(field.children);
        }
      });

    (schema?.sections || []).forEach((section) => visit(section.fields));

    return result;
  }, [schema]);

  const scoreWeightTotal = scoreFields.reduce(
    (total, field) => total + Number(field.weight || 0),
    0
  );

  async function validateDraft(draft) {
    const response = await API.post(
      `/events/${encodeURIComponent(eventId)}/evaluation/ai-validate`,
      { schema: draft }
    );

    if (!response.data?.success || !response.data.data?.schema) {
      const details =
        response.data?.details || response.data?.data?.details;

      throw new Error(
        [
          response.data?.error ||
            'Correct the evaluation structure before continuing.',
          ...(Array.isArray(details) ? details.slice(0, 3) : []),
        ].join(' ')
      );
    }

    return response.data.data.schema;
  }

  async function generate() {
    if (prompt.trim().length < 10) {
      setError('Describe the evaluation in at least 10 characters.');
      return;
    }

    setIsGenerating(true);
    setError('');

    try {
      const response = await API.post(
        `/events/${encodeURIComponent(eventId)}/evaluation/ai-generate`,
        {
          prompt: prompt.trim(),
          draftLabels: collectDraftLabels(schema || baseSchema),
          requireEvidenceQuestions,
        }
      );

      if (!response.data?.success || !response.data.data?.schema) {
        throw new Error(
          response.data?.error ||
            'Unable to generate an evaluation schema.'
        );
      }

      const {
        schema: combined,
        weightsRebalanced: rebalanced,
      } = mergeEvaluationSchemas(
        schema || baseSchema,
        response.data.data.schema
      );

      setSchema(await validateDraft(combined));
      setWeightsRebalanced((current) => current || rebalanced);
      setIsEditing(false);
    } catch (requestError) {
      setError(
        requestErrorMessage(
          requestError,
          'Unable to generate an evaluation schema.'
        )
      );
    } finally {
      setIsGenerating(false);
    }
  }

  function updateSection(index, changes) {
    setSchema((current) => ({
      ...current,
      sections: current.sections.map((section, sectionIndex) =>
        sectionIndex === index
          ? { ...section, ...changes }
          : section
      ),
    }));
  }

  async function showPreview() {
    setIsApplying(true);
    setError('');

    try {
      setSchema(await validateDraft(schema));
      setIsEditing(false);
    } catch (requestError) {
      setError(
        requestErrorMessage(
          requestError,
          'Correct the evaluation structure before previewing it.'
        )
      );
    } finally {
      setIsApplying(false);
    }
  }

  async function apply() {
    if (
      !schema ||
      (scoreFields.length &&
        Math.abs(scoreWeightTotal - 100) > 0.01)
    ) {
      return;
    }

    setIsApplying(true);
    setError('');

    try {
      const validated = await validateDraft(schema);

      onApply(validated);

      setOpen(false);
      setSchema(null);
      setBaseSchema(null);
      setPrompt('');
      setError('');
      setWeightsRebalanced(false);
    } catch (requestError) {
      setError(
        requestErrorMessage(
          requestError,
          'Unable to validate the evaluation structure.'
        )
      );
    } finally {
      setIsApplying(false);
    }
  }

  function openBuilder() {
    setOpen(true);
    setSchema(value || null);
    setBaseSchema(value || null);
    setRequireEvidenceQuestions(false);
    setWeightsRebalanced(false);
    setIsEditing(false);
    setPrompt(value ? `Add new evaluation criteria to ${value.title}.` : '');
    setError('');
  }

  function closeBuilder() {
    if (isGenerating || isApplying) return;
    setOpen(false);
  }

  return (
    <section className="ai-builder-entry">
      <div className="ai-builder-entry-copy">
        <strong>Build a richer rubric with AI</strong>
        <span>
          Generate structured judge fields from your event brief,
          then review every suggestion.
        </span>
      </div>

      <button
        type="button"
        className="ai-builder-open-button"
        onClick={openBuilder}
      >
        AI Assist
      </button>

      {value && (
        <div className="ai-schema-saved">
          <span>
            <strong>{value.title}</strong> | {value.sections.length} sections added
          </span>

          <button
            type="button"
            onClick={openBuilder}
          >
            Edit schema
          </button>

          <button
            type="button"
            onClick={() => onApply(null)}
          >
            Remove
          </button>
        </div>
      )}

      {open && (
        <div
          className="ai-builder-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeBuilder();
            }
          }}
        >
          <section
            className="ai-builder-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ai-builder-title"
          >
            <header className="ai-builder-dialog-header">
              <div>
                <span>ORGANIZER TOOL</span>
                <h2 id="ai-builder-title">AI Criteria Builder</h2>
                <p>
                  AI drafts the form. You stay in control of what judges see.
                </p>
              </div>

              <button
                type="button"
                aria-label="Close AI builder"
                onClick={closeBuilder}
              >
                Close
              </button>
            </header>

            <div className="ai-builder-context">
              <strong>Event context</strong>
              <span>
                {event?.name || 'Event'} | {event?.type || 'Type not set'}
              </span>

              <p>
                {event?.description ||
                  'No event description has been added.'}
              </p>

              <small>
                Current evaluation: {model} | Existing criteria:{' '}
                {existingCriteria.length
                  ? existingCriteria.join(', ')
                  : 'None yet'}
              </small>
            </div>

            {!schema && (
              <>
                <div className="ai-builder-prompt">
                  <label htmlFor="ai-builder-new-prompt">
                    Describe how judges should evaluate this event
                  </label>
                  <textarea
                    id="ai-builder-new-prompt"
                    rows={5}
                    maxLength={5000}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder="Create a detailed evaluation focusing on innovation, technical implementation, practical impact and presentation. Include sub-criteria and required judge questions."
                  />
                  <label className="ai-schema-required">
                    <input
                      type="checkbox"
                      checked={requireEvidenceQuestions}
                      disabled={isGenerating || isApplying}
                      onChange={(event) => setRequireEvidenceQuestions(event.target.checked)}
                    />
                    Require one matching evidence question for each score field
                  </label>
                </div>

                <div className="ai-builder-dialog-actions">
                  <button
                    type="button"
                    className="ai-builder-secondary"
                    onClick={closeBuilder}
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    className="ai-builder-primary"
                    onClick={generate}
                    disabled={isGenerating}
                  >
                    {isGenerating ? 'Generating...' : 'Generate schema'}
                  </button>
                </div>
              </>
            )}

            {schema && !isEditing && (
              <div className="ai-schema-review ai-schema-preview">
                <div className="ai-schema-review-heading">
                  <div>
                    <span>REVIEW BEFORE APPLYING</span>
                    <h3>Generated evaluation</h3>
                  </div>
                </div>

                <div className="ai-builder-prompt">
                  <label htmlFor="ai-builder-regeneration-prompt">
                    Regeneration instructions
                  </label>
                  <textarea
                    id="ai-builder-regeneration-prompt"
                    rows={3}
                    maxLength={5000}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder="Describe what you want to change."
                  />
                  <label className="ai-schema-required">
                    <input
                      type="checkbox"
                      checked={requireEvidenceQuestions}
                      disabled={isGenerating || isApplying}
                      onChange={(event) => setRequireEvidenceQuestions(event.target.checked)}
                    />
                    Require one matching evidence question for each score field
                  </label>
                </div>

                <div className="ai-schema-preview-card">
                  {retainedCriteria.length > 0 && (
                    <section className="ai-schema-preview-section">
                      <div>
                        <h5>Existing evaluation retained</h5>
                        <p>
                          These criteria remain part of the combined judge form.
                        </p>
                      </div>

                      <ul>
                        {retainedCriteria.map((criterion, index) => (
                          <li key={`${criterion}-${index}`}>
                            {criterion}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {/* Interactive renderer shared with the Judge Evaluation Session */}
                  <DynamicEvaluationFields
                    schema={schema}
                    scores={{}}
                    textAnswers={{}}
                    flags={{}}
                    readOnly={true}
                    onScoreChange={() => {}}
                    onTextChange={() => {}}
                    onFlagChange={() => {}}
                  />
                </div>

                {scoreFields.length > 0 && (
                  <p className="ai-schema-weight valid">
                    Scores within this AI rubric total 100%.
                  </p>
                )}

                {weightsRebalanced && (
                  <p className="ai-schema-scoring-note" role="status">
                    New score criteria were added. Their weights were
                    proportionally balanced with the accepted AI criteria
                    to keep this additional rubric at 100%. Review the
                    weights before applying.
                  </p>
                )}

                <div className="ai-builder-dialog-actions">
                  <button
                    type="button"
                    className="ai-builder-secondary"
                    onClick={() => setIsEditing(true)}
                    disabled={isApplying}
                  >
                    Edit
                  </button>

                  <button
                    type="button"
                    className="ai-builder-secondary"
                    onClick={generate}
                    disabled={
                      isGenerating ||
                      isApplying ||
                      prompt.trim().length < 10
                    }
                  >
                    {isGenerating
                      ? 'Generating...'
                      : 'Generate additional fields'}
                  </button>

                  <button
                    type="button"
                    className="ai-builder-primary"
                    onClick={apply}
                    disabled={
                      isApplying ||
                      (scoreFields.length > 0 &&
                        Math.abs(scoreWeightTotal - 100) > 0.01)
                    }
                  >
                    {isApplying ? 'Validating...' : 'Add to Evaluation'}
                  </button>
                </div>
              </div>
            )}

            {schema && isEditing && (
              <div className="ai-schema-review">
                <div className="ai-schema-review-heading">
                  <div>
                    <span>EDIT GENERATED STRUCTURE</span>
                    <h3>{schema.title}</h3>
                  </div>

                  <div className="ai-schema-section-tools">
                    <button
                      type="button"
                      className="ai-builder-secondary"
                      onClick={showPreview}
                      disabled={isApplying}
                    >
                      {isApplying ? 'Validating...' : 'Preview'}
                    </button>

                    <button
                      type="button"
                      className="ai-builder-secondary"
                      onClick={generate}
                      disabled={
                        isGenerating ||
                        isApplying ||
                        prompt.trim().length < 10
                      }
                    >
                      {isGenerating
                        ? 'Generating...'
                        : 'Generate additional fields'}
                    </button>
                  </div>
                </div>

                <label className="ai-schema-title">
                  Title
                  <input
                    value={schema.title}
                    onChange={(event) =>
                      setSchema({
                        ...schema,
                        title: event.target.value,
                      })
                    }
                    maxLength={150}
                  />
                </label>

                <label className="ai-schema-title">
                  Description
                  <textarea
                    value={schema.description || ''}
                    onChange={(event) =>
                      setSchema({
                        ...schema,
                        description: event.target.value,
                      })
                    }
                    rows={2}
                    maxLength={1000}
                  />
                </label>

                {schema.sections.map((section, sectionIndex) => (
                  <article className="ai-schema-section" key={section.id}>
                    <div className="ai-schema-section-tools">
                      <strong>Section {sectionIndex + 1}</strong>

                      <div>
                        <button
                          type="button"
                          onClick={() =>
                            setSchema({
                              ...schema,
                              sections: moveItem(
                                schema.sections,
                                sectionIndex,
                                -1
                              ),
                            })
                          }
                        >
                          Up
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setSchema({
                              ...schema,
                              sections: moveItem(
                                schema.sections,
                                sectionIndex,
                                1
                              ),
                            })
                          }
                        >
                          Down
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setSchema({
                              ...schema,
                              sections: schema.sections.filter(
                                (_, index) => index !== sectionIndex
                              ),
                            })
                          }
                        >
                          Remove section
                        </button>
                      </div>
                    </div>

                    <label>
                      Section name
                      <input
                        value={section.name}
                        onChange={(event) =>
                          updateSection(sectionIndex, {
                            name: event.target.value,
                          })
                        }
                        maxLength={150}
                      />
                    </label>

                    <label>
                      Description
                      <input
                        value={section.description || ''}
                        onChange={(event) =>
                          updateSection(sectionIndex, {
                            description: event.target.value,
                          })
                        }
                        maxLength={1000}
                      />
                    </label>

                    {section.fields.map((field, fieldIndex) => (
                      <FieldEditor
                        key={field.id}
                        field={field}
                        onChange={(updated) =>
                          updateSection(sectionIndex, {
                            fields: updateFieldTree(
                              section.fields,
                              field.id,
                              () => updated
                            ),
                          })
                        }
                        onRemove={() =>
                          updateSection(sectionIndex, {
                            fields: removeFieldTree(
                              section.fields,
                              field.id
                            ),
                          })
                        }
                        onMove={(direction) =>
                          updateSection(sectionIndex, {
                            fields: moveItem(
                              section.fields,
                              fieldIndex,
                              direction
                            ),
                          })
                        }
                      />
                    ))}

                    <button
                      type="button"
                      className="ai-builder-add-field"
                      onClick={() =>
                        updateSection(sectionIndex, {
                          fields: [
                            ...section.fields,
                            {
                              id: idFor(),
                              type: 'text',
                              label: 'New field',
                              description: '',
                              rationale: '',
                              required: false,
                            },
                          ],
                        })
                      }
                    >
                      + Add field
                    </button>
                  </article>
                ))}

                <button
                  type="button"
                  className="ai-builder-add-section"
                  onClick={() =>
                    setSchema({
                      ...schema,
                      sections: [
                        ...schema.sections,
                        {
                          id: idFor(),
                          name: 'New section',
                          description: '',
                          fields: [
                            {
                              id: idFor(),
                              type: 'text',
                              label: 'New field',
                              description: '',
                              rationale: '',
                              required: false,
                            },
                          ],
                        },
                      ],
                    })
                  }
                >
                  + Add section
                </button>

                {weightsRebalanced && (
                  <p className="ai-schema-scoring-note" role="status">
                    New score criteria were added. Their weights were
                    proportionally balanced with the accepted AI criteria.
                    Review the weights before applying.
                  </p>
                )}

                {scoreFields.length > 0 && (
                  <p
                    className={`ai-schema-weight ${
                      Math.abs(scoreWeightTotal - 100) <= 0.01
                        ? 'valid'
                        : ''
                    }`}
                  >
                    AI rubric score weights:{' '}
                    {Number(scoreWeightTotal.toFixed(2))}% / 100%.{' '}
                    {Math.abs(scoreWeightTotal - 100) > 0.01 &&
                      'Adjust weights before adding.'}
                  </p>
                )}

                <p className="ai-schema-scoring-note">
                  Numeric fields form a separate AI rubric. The event's
                  original criteria and score calculation remain unchanged.
                </p>

                <div className="ai-builder-dialog-actions">
                  <button
                    type="button"
                    className="ai-builder-secondary"
                    onClick={() => setSchema(null)}
                  >
                    Back to prompt
                  </button>

                  <button
                    type="button"
                    className="ai-builder-secondary"
                    onClick={closeBuilder}
                  >
                    Cancel
                  </button>

                  <button
                    type="button"
                    className="ai-builder-primary"
                    onClick={apply}
                    disabled={
                      isApplying ||
                      !schema.sections.length ||
                      (scoreFields.length > 0 &&
                        Math.abs(scoreWeightTotal - 100) > 0.01)
                    }
                  >
                    {isApplying ? 'Validating...' : 'Add to Evaluation'}
                  </button>
                </div>
              </div>
            )}

            {error && (
              <p className="ai-builder-error" role="alert">
                {error}
              </p>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
