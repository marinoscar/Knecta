import { Box, Paper, Typography, IconButton, useTheme, Chip, Button, Tooltip } from '@mui/material';
import { ContentCopy as CopyIcon, Verified as VerifiedIcon } from '@mui/icons-material';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import type { DataChatMessage } from '../../types';
import { getDataTableComponents } from './DataTable';
import { ClarificationCard } from './ClarificationCard';
import { ChartRenderer } from './ChartRenderer';
import { VERIFICATION_STATUS_DISPLAY, verificationStatusOf } from './verificationStatus';
import { StatusChip } from '../../ui';
import { AnswerFeedback } from './AnswerFeedback';
import { AnswerLimitations } from './AnswerLimitations';
import { EvidenceReceipt, answerFacts } from './EvidenceReceipt';

interface ChatMessageProps {
  message: DataChatMessage;
  onClarificationAnswer?: (response: string) => void;
  onProceedWithAssumptions?: () => void;
  isStreaming?: boolean;
  /** "Mark as verified" (DA2.15); given only to users with ontologies:write, for answers that ran SQL. */
  onMarkVerified?: () => void;
  /** The chat id, given only where the owner may rate answers (DA4.18): not in shared views or benchmark chats. */
  feedbackChatId?: string;
}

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

export function ChatMessage({
  message,
  onClarificationAnswer,
  onProceedWithAssumptions,
  isStreaming,
  onMarkVerified,
  feedbackChatId,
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

  return (
    <Box
      sx={{
        display: 'flex',
        justifyContent: 'flex-start',
        mb: 2,
      }}
    >
      <Paper
        sx={{
          maxWidth: '85%',
          px: 2,
          py: 1.5,
          bgcolor: theme.palette.background.paper,
          borderRadius: 2,
        }}
      >
        {showTyping ? (
          <TypingIndicator />
        ) : (
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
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
            }}
          >
            {message.content}
          </ReactMarkdown>
        )}

        {/* Stopped by the person while the answer was being written */}
        {message.interrupted && (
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

        {/* Interactive Charts from Step Results */}
        {message.metadata?.stepResults?.map((step) =>
          step.chartSpec ? (
            <Box key={`chart-${step.stepId}`}>
              <ChartRenderer chartSpec={step.chartSpec} />
            </Box>
          ) : null
        )}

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
            />
          )}

        {/* Verification and lineage info for completed messages */}
        {message.status === 'complete' && message.metadata?.verificationReport && (
          <Box sx={{ mt: 1, pt: 1, borderTop: 1, borderColor: 'divider' }}>
            <Chip
              label={VERIFICATION_STATUS_DISPLAY[verificationStatusOf(message.metadata.verificationReport)!].messageLabel}
              color={VERIFICATION_STATUS_DISPLAY[verificationStatusOf(message.metadata.verificationReport)!].color}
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

        {/* Verified query label and action (DA2.15) */}
        {message.status === 'complete' && (message.metadata?.verifiedQueryUsed || onMarkVerified) && (
          <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            {message.metadata?.verifiedQueryUsed && (
              <Tooltip title={`Follows the verified query “${message.metadata.verifiedQueryUsed.question}”`}>
                <span>
                  <StatusChip status="succeeded" label="Based on a verified query" />
                </span>
              </Tooltip>
            )}
            {onMarkVerified && (
              <Button
                size="small"
                variant="text"
                startIcon={<VerifiedIcon />}
                onClick={(e) => {
                  e.stopPropagation();
                  onMarkVerified();
                }}
              >
                Mark as verified
              </Button>
            )}
          </Box>
        )}

        {/* Answer feedback (DA4.18) */}
        {feedbackChatId && message.status === 'complete' && (
          <AnswerFeedback chatId={feedbackChatId} messageId={message.id} initial={message.feedback ?? null} />
        )}
        {/* How this was answered: the evidence receipt (DA4.5) */}
        {message.status === 'complete' && <EvidenceReceipt evidence={message.metadata?.evidence} />}
      </Paper>
    </Box>
  );
}
