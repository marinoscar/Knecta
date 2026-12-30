import type { ReactNode } from 'react';
import { Box, Paper, Typography, IconButton, useTheme, Chip, Button, Tooltip, type Theme } from '@mui/material';
import type { Components } from 'react-markdown';
import { BookmarkAddOutlined as SaveQueryIcon, ContentCopy as CopyIcon } from '@mui/icons-material';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import type { DataChatMessage } from '../../types';
import { getDataTableComponents } from './DataTable';
import { ClarificationCard } from './ClarificationCard';
import { ChartRenderer } from './ChartRenderer';
import { verificationMessageDisplay } from './verificationStatus';
import { verifiedQueryLabelOf } from './verifiedQuery';
import { StatusChip } from '../../ui';
import { AnswerFeedback, GivenFeedback } from './AnswerFeedback';
import { AnswerLimitations } from './AnswerLimitations';
import { AnswerModelName, answerModelName } from './answerModel';
import { EvidenceReceipt, answerFacts } from './EvidenceReceipt';
import { HowIReadQuestion } from './HowIReadQuestion';
import { ChartPanel } from './ChartPanel';
import { ResultTable } from './ResultTable';
import { AnswerStatusRow } from './AnswerStatusRow';
import { isCardAnswer, splitHeadline, tableSteps } from './answerCard';
import { ResearchReport } from './ResearchReport';
import { researchReportOf } from './researchView';
import { answeringSteps, combinesOf, connectionsRead } from './answerSources';
import { MessageConnectionNames } from './ConnectionNames';
import { ConnectionsChip } from './ConnectionsChip';
import { MissingItemsCard } from './MissingItemsCard';
import { SourceRefusalNote } from './SourceRefusalNote';

interface ChatMessageProps {
  message: DataChatMessage;
  onClarificationAnswer?: (response: string) => void;
  /** False: a question back is shown with nothing to answer. */
  canAnswer?: boolean;
  onProceedWithAssumptions?: () => void;
  isStreaming?: boolean;
  /** "Save as verified query" (DA2.15); given only to users with ontologies:write, for answers that ran SQL and did not fail verification. */
  onMarkVerified?: () => void;
  /** "View SQL" of a data answer (DA4.21): opens the Insights panel at its SQL section. */
  onViewSql?: () => void;
  /** Extra actions at the end of the answer card's status row, after the answer feedback. */
  answerActions?: ReactNode;
  /** The chat id, given only where the owner may rate answers (DA4.18): not in shared views or benchmark chats. */
  feedbackChatId?: string;
  /** The owner's own chat while feedback is switched off (ANS.9): the rating already given shows, with no buttons. */
  showGivenFeedback?: boolean;
  /** A research report's "View queries" (DA4.16): opens the Insights panel at that finding's queries. */
  onViewFindingQueries?: (findingId: string) => void;
  /** The chat's ontology, given only where the viewer may open ontologies: a research report (#508) and the missing items (#1235) link to it. */
  ontologyId?: string;
  /** Question usage is recorded: an item with no data was added to the data gaps (#1235). */
  gapsRecorded?: boolean;
  /** The chat's semantic model, given only to someone who may check its relationships (#649). */
  checkModelId?: string;
  /**
   * The message as a record, for a reader who is not in the chat (ANS.6, #977):
   * nothing that writes, sends or needs the chat's owner, whatever the other
   * props say, and no frame of its own.
   */
  readOnly?: boolean;
}

/** The props a read-only message keeps. */
const readOnlyProps = ({ message, ontologyId }: ChatMessageProps): ChatMessageProps => ({ message, ontologyId, readOnly: true });

function TypingIndicator() {
  return (
    <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center', p: 1 }}>
      <Box
        sx={{
          width: 8,
          height: 8,
          borderRadius: '50%',
          bgcolor: 'text.secondary',
          animation: 'typing 1.4s infinite',
          animationDelay: '0s',
          '@keyframes typing': {
            '0%, 60%, 100%': { opacity: 0.3 },
            '30%': { opacity: 1 },
          },
        }}
      />
      <Box
        sx={{
          width: 8,
          height: 8,
          borderRadius: '50%',
          bgcolor: 'text.secondary',
          animation: 'typing 1.4s infinite',
          animationDelay: '0.2s',
        }}
      />
      <Box
        sx={{
          width: 8,
          height: 8,
          borderRadius: '50%',
          bgcolor: 'text.secondary',
          animation: 'typing 1.4s infinite',
          animationDelay: '0.4s',
        }}
      />
    </Box>
  );
}

function CodeBlock({ language, code }: { language?: string; code: string }) {
  const handleCopy = () => {
    navigator.clipboard.writeText(code);
  };

  return (
    <Box sx={{ position: 'relative', my: 1 }}>
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          px: 2,
          py: 0.5,
          bgcolor: '#282c34',
          borderTopLeftRadius: 4,
          borderTopRightRadius: 4,
        }}
      >
        <Typography variant="caption" sx={{ color: '#abb2bf', fontFamily: 'monospace' }}>
          {language || 'code'}
        </Typography>
        <IconButton size="small" onClick={handleCopy} sx={{ color: '#abb2bf' }}>
          <CopyIcon fontSize="small" />
        </IconButton>
      </Box>
      <SyntaxHighlighter
        language={language || 'text'}
        style={oneDark}
        customStyle={{
          margin: 0,
          borderTopLeftRadius: 0,
          borderTopRightRadius: 0,
          borderBottomLeftRadius: 4,
          borderBottomRightRadius: 4,
        }}
      >
        {code}
      </SyntaxHighlighter>
    </Box>
  );
}

/** Markdown renderers of an answer. `hideTables`: the answer card shows the result table from the rows instead (DA4.21). */
function markdownComponents(theme: Theme, options: { hideTables?: boolean; headline?: boolean } = {}): Components {
  return {
    ...getDataTableComponents(),
    code({ node, inline, className, children, ...props }) {
      const match = /language-(\w+)/.exec(className || '');
      const code = String(children).replace(/\n$/, '');

      if (!inline && match) {
        return <CodeBlock language={match[1]} code={code} />;
      }

      return (
        <Box
          component="code"
          sx={{
            bgcolor: theme.palette.action.hover,
            px: 0.75,
            py: 0.25,
            borderRadius: 0.5,
            fontFamily: 'monospace',
            fontSize: '0.875em',
          }}
          {...props}
        >
          {children}
        </Box>
      );
    },
    img({ src, alt }) {
      // Handle base64 images
      if (src?.startsWith('data:image')) {
        return (
          <Box
            component="img"
            src={src}
            alt={alt}
            sx={{
              maxWidth: '100%',
              height: 'auto',
              borderRadius: 1,
              my: 1,
            }}
          />
        );
      }
      return (
        <Box
          component="img"
          src={src}
          alt={alt}
          sx={{
            maxWidth: '100%',
            height: 'auto',
            borderRadius: 1,
            my: 1,
          }}
        />
      );
    },
    p({ children }) {
      return (
        <Typography variant="body1" component="p" sx={{ mb: 1 }}>
          {children}
        </Typography>
      );
    },
    h1: ({ children }) => (
      <Typography variant="h5" sx={{ mt: 2, mb: 1, fontWeight: 'bold' }}>
        {children}
      </Typography>
    ),
    h2: ({ children }) => (
      <Typography variant="h6" sx={{ mt: 2, mb: 1, fontWeight: 'bold' }}>
        {children}
      </Typography>
    ),
    h3: ({ children }) => (
      <Typography variant="subtitle1" sx={{ mt: 1.5, mb: 1, fontWeight: 'bold' }}>
        {children}
      </Typography>
    ),
    ul: ({ children }) => (
      <Box component="ul" sx={{ pl: 2, my: 1 }}>
        {children}
      </Box>
    ),
    ol: ({ children }) => (
      <Box component="ol" sx={{ pl: 2, my: 1 }}>
        {children}
      </Box>
    ),
    ...(options.hideTables ? { table: () => null } : {}),
    ...(options.headline
      ? {
          p: ({ children }) => (
            <Typography variant="h6" component="p" sx={{ fontWeight: 500, lineHeight: 1.4, mb: 0.5 }}>
              {children}
            </Typography>
          ),
        }
      : {}),
  } as Components;
}

/**
 * The narrative of a data answer (DA4.21): the headline (first paragraph),
 * then the rest without the Markdown table the model wrote; the result table
 * is built from the rows.
 */
function AnswerNarrative({ content, theme }: { content: string; theme: Theme }) {
  const { headline, rest } = splitHeadline(content);
  return (
    <Box data-testid="answer-narrative">
      {headline && (
        <Box data-testid="answer-headline">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents(theme, { headline: true })}>
            {headline}
          </ReactMarkdown>
        </Box>
      )}
      {rest && (
        <Box sx={{ color: 'text.secondary' }}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents(theme, { hideTables: true })}>
            {rest}
          </ReactMarkdown>
        </Box>
      )}
    </Box>
  );
}

/** A read-only message stands in the page's own card. */
const NO_FRAME = { width: '100%', maxWidth: '100%', px: 0, py: 0, border: 0, boxShadow: 'none', backgroundImage: 'none', bgcolor: 'transparent' } as const;

/** One message; an answer over several connections names them by the labels it stored (#649). */
export function ChatMessage(props: ChatMessageProps) {
  return (
    <MessageConnectionNames sources={props.message.metadata?.sourcesUsed}>
      <MessageBody {...(props.readOnly ? readOnlyProps(props) : props)} />
    </MessageConnectionNames>
  );
}

function MessageBody({
  message,
  onClarificationAnswer,
  canAnswer = true,
  onProceedWithAssumptions,
  isStreaming,
  onMarkVerified,
  onViewSql,
  answerActions,
  feedbackChatId,
  showGivenFeedback = false,
  onViewFindingQueries,
  ontologyId,
  gapsRecorded,
  checkModelId,
  readOnly = false,
}: ChatMessageProps) {
  const theme = useTheme();
  const isUser = message.role === 'user';

  if (isUser) {
    return (
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'flex-end',
          mb: 2,
        }}
      >
        <Paper
          sx={{
            maxWidth: '70%',
            px: 2,
            py: 1.5,
            bgcolor: theme.palette.primary.main,
            color: theme.palette.primary.contrastText,
            borderRadius: 2,
          }}
        >
          <Typography variant="body1" sx={{ whiteSpace: 'pre-wrap' }}>
            {message.content}
          </Typography>
        </Paper>
      </Box>
    );
  }

  // Assistant message
  const showTyping = message.status === 'generating' && !message.content;
  // A completed data answer with stored rows reads as a card (DA4.21); others keep the bubble
  const card = isCardAnswer(message);
  const verifiedQueryLabel = verifiedQueryLabelOf(message);
  const steps = card ? answeringSteps(message.metadata?.stepResults) : [];
  const combines = combinesOf(message.metadata).map((c) => c.combine);
  const rowsByStep = card ? new Map(tableSteps(message).map((t) => [t.stepId, t])) : new Map();
  const multiStep = rowsByStep.size > 1;
  // Answer feedback (DA4.18) leads the answer's actions: inline in the card's status row, else after the receipt
  const feedback =
    feedbackChatId && message.status === 'complete' ? (
      <AnswerFeedback chatId={feedbackChatId} messageId={message.id} initial={message.feedback ?? null} inline={card} />
    ) : showGivenFeedback && message.feedback && message.status === 'complete' ? (
      <GivenFeedback feedback={message.feedback} />
    ) : null;
  const actions =
    feedback || answerActions ? (
      <>
        {feedback}
        {answerActions}
      </>
    ) : undefined;

  // A Deep research report (DA4.16): rendered from `metadata.research`, the same live, after a reload and when shared
  const research = message.status === 'complete' ? researchReportOf(message.metadata) : null;
  if (research) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'flex-start', mb: readOnly ? 0 : 2 }}>
        <Paper
          variant="outlined"
          data-testid="research-report-card"
          sx={{
            width: '100%',
            minWidth: 0,
            px: { xs: 1.5, sm: 2.5 },
            py: { xs: 1.5, sm: 2 },
            bgcolor: theme.palette.background.paper,
            borderRadius: 2,
            ...(readOnly && NO_FRAME),
          }}
        >
          <ResearchReport
            view={research}
            metadata={message.metadata}
            durationMs={message.metadata?.durationMs ?? null}
            onViewFindingQueries={onViewFindingQueries}
            ontologyId={ontologyId}
            connections={connectionsRead(message.metadata)}
            checkModelId={checkModelId}
            executedQueries={message.metadata?.executedQueries}
            renderMarkdown={(text) => (
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents(theme)}>
                {text}
              </ReactMarkdown>
            )}
          />
          <MissingItemsCard metadata={message.metadata} ontologyId={ontologyId} recorded={gapsRecorded} />
          <AnswerLimitations caveats={message.metadata?.caveats} />
          {actions && (
            <Box
              onClick={(e) => e.stopPropagation()}
              sx={{ mt: 1.5, pt: 1.5, borderTop: 1, borderColor: 'divider', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}
              data-testid="answer-actions"
            >
              {actions}
            </Box>
          )}
        </Paper>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        display: 'flex',
        justifyContent: 'flex-start',
        mb: readOnly ? 0 : 2,
      }}
    >
      <Paper
        variant={card ? 'outlined' : 'elevation'}
        data-testid={card ? 'answer-card' : undefined}
        sx={{
          maxWidth: card ? '100%' : '85%',
          width: card ? '100%' : undefined,
          minWidth: 0,
          px: card ? { xs: 1.5, sm: 2.5 } : 2,
          py: card ? { xs: 1.5, sm: 2 } : 1.5,
          bgcolor: theme.palette.background.paper,
          borderRadius: 2,
          ...(readOnly && NO_FRAME),
        }}
      >
        {showTyping ? (
          <TypingIndicator />
        ) : card ? (
          <AnswerNarrative content={message.content} theme={theme} />
        ) : (
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={markdownComponents(theme)}
          >
            {message.content}
          </ReactMarkdown>
        )}

        {/* Stopped by the person while the answer was being written */}
        {(message.interrupted || message.status === 'cancelled') && (
          <Typography
            variant="caption"
            color="text.secondary"
            component="p"
            role="status"
            data-testid="message-interrupted"
            sx={{ mt: message.content ? 1 : 0, fontStyle: 'italic' }}
          >
            {message.content ? 'Stopped. This answer is incomplete.' : 'Stopped before an answer was written.'}
          </Typography>
        )}

        {card ? (
          <>
            {/* How I read your question, from the evidence receipt (DA4.21) */}
            <HowIReadQuestion evidence={message.metadata?.evidence} combines={combines} executedQueries={message.metadata?.executedQueries} />

            {/* Per step: the chart, then the result table from the stored rows */}
            {steps.map((step) => {
              const rows = rowsByStep.get(step.stepId);
              if (!step.chartSpec && !rows) return null;
              return (
                <Box key={`step-${step.stepId}`} sx={{ mt: 2 }}>
                  {multiStep && (
                    <Typography variant="overline" component="h3" color="text.secondary" sx={{ display: 'block', lineHeight: 1.8 }}>
                      Step {step.stepId}: {step.description}
                    </Typography>
                  )}
                  {step.chartSpec && <ChartPanel chartSpec={step.chartSpec} />}
                  {rows && (
                    <ResultTable
                      columns={rows.columns}
                      rows={rows.rows}
                      rowCount={rows.rowCount}
                      truncated={rows.truncated}
                      title={step.chartSpec?.title ?? step.description}
                    />
                  )}
                </Box>
              );
            })}
          </>
        ) : (
          /* Interactive Charts from Step Results */
          answeringSteps(message.metadata?.stepResults).map((step) =>
            step.chartSpec ? (
              <Box key={`chart-${step.stepId}`}>
                <ChartRenderer chartSpec={step.chartSpec} />
              </Box>
            ) : null
          )
        )}

        {/* Data of several connections that could not be brought together (#649) */}
        {message.status === 'complete' && <SourceRefusalNote metadata={message.metadata} checkModelId={checkModelId} />}

        {/* Business items the answer had no data for (#1235) */}
        {message.status === 'complete' && <MissingItemsCard metadata={message.metadata} ontologyId={ontologyId} recorded={gapsRecorded} />}

        {/* Limitations of the answer, from metadata (DA4.5) */}
        {message.status === 'complete' && (
          <AnswerLimitations caveats={message.metadata?.caveats ?? message.metadata?.evidence?.caveats} />
        )}

        {/* Clarification card for messages awaiting clarification */}
        {message.status === 'clarification_needed' &&
          message.metadata?.clarificationQuestions && (
            <ClarificationCard
              questions={message.metadata.clarificationQuestions}
              onAnswer={(response) => onClarificationAnswer?.(response)}
              onProceedWithAssumptions={() => onProceedWithAssumptions?.()}
              disabled={isStreaming}
              readOnly={readOnly || !canAnswer}
            />
          )}

        {card ? (
          /* Status row and actions (DA4.21) */
          <AnswerStatusRow
            message={message}
            onViewSql={onViewSql}
            onMarkVerified={onMarkVerified}
            actions={actions}
          />
        ) : (
          <>
            {/* Verification and lineage info for completed messages */}
            {message.status === 'complete' && message.metadata?.verificationReport && (
              <Box sx={{ mt: 1, pt: 1, borderTop: 1, borderColor: 'divider' }}>
                <Chip
                  label={verificationMessageDisplay(message.metadata.verificationReport)!.label}
                  color={verificationMessageDisplay(message.metadata.verificationReport)!.color}
                  size="small"
                  variant="outlined"
                  sx={{ mr: 1 }}
                />
                {answerFacts(message.metadata) && (
                  <Typography variant="caption" color="text.secondary" component="span">
                    {answerFacts(message.metadata)}
                  </Typography>
                )}
              </Box>
            )}

            {message.status === 'complete' && connectionsRead(message.metadata).length > 1 && (
              <Box sx={{ mt: 1 }}>
                <ConnectionsChip sourceKeys={connectionsRead(message.metadata)} />
              </Box>
            )}

            {message.status === 'complete' && answerModelName(message.metadata) && (
              <Box sx={{ mt: 1 }}>
                <AnswerModelName metadata={message.metadata} />
              </Box>
            )}

            {/* Verified query label and action (DA2.15) */}
            {message.status === 'complete' && (verifiedQueryLabel || onMarkVerified) && (
              <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
                {verifiedQueryLabel && (
                  <Tooltip title={`Follows the verified query “${verifiedQueryLabel.question}”`}>
                    <span>
                      <StatusChip status="succeeded" label="Based on a verified query" />
                    </span>
                  </Tooltip>
                )}
                {onMarkVerified && (
                  <Button
                    size="small"
                    variant="text"
                    startIcon={<SaveQueryIcon />}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMarkVerified();
                    }}
                  >
                    Save as verified query
                  </Button>
                )}
              </Box>
            )}

            {/* How this was answered: the evidence receipt (DA4.5) */}
            {message.status === 'complete' && <EvidenceReceipt evidence={message.metadata?.evidence} combines={combines} executedQueries={message.metadata?.executedQueries} />}
            {message.status === 'complete' && actions}
          </>
        )}
      </Paper>
    </Box>
  );
}
