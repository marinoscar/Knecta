import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ChatInput } from '../../../components/data-agent/ChatInput';
import { DEEP_RESEARCH_HINT } from '../../../components/ask';
import { MODELS, OPUS } from '../../helpers/models';

describe('ChatInput', () => {
  const mockOnSend = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Basic Rendering', () => {
    it('renders input field', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      expect(input).toBeInTheDocument();
    });

    it('renders send button', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const sendButton = screen.getByRole('button', { name: 'Ask' });
      expect(sendButton).toBeInTheDocument();
    });
  });


  describe('Input Behavior', () => {
    it('allows typing in input field', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, 'Test question');

      expect(input).toHaveValue('Test question');
    });

    it('sends message when send button is clicked', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, 'Test question');

      const sendButton = screen.getByRole('button', { name: 'Ask' });
      await user.click(sendButton);

      expect(mockOnSend).toHaveBeenCalledWith('Test question', 'standard');
    });

    it('clears input after sending', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, 'Test question');
      await user.click(screen.getByRole('button', { name: 'Ask' }));

      expect(input).toHaveValue('');
    });

    it('sends message when Enter is pressed', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, 'Test question{Enter}');

      expect(mockOnSend).toHaveBeenCalledWith('Test question', 'standard');
    });

    it('multiline input is supported', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');

      // Component uses multiline prop, so it should support multiple lines
      expect(input.tagName).toBe('TEXTAREA');
    });

    it('trims whitespace before sending', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, '  Test question  {Enter}');

      expect(mockOnSend).toHaveBeenCalledWith('Test question', 'standard');
    });

    it('does not send empty or whitespace-only messages', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      // Send button should be disabled when input is empty
      const sendButton = screen.getByRole('button', { name: 'Ask' });
      expect(sendButton).toBeDisabled();

      // Verify onSend was never called
      expect(mockOnSend).not.toHaveBeenCalled();
    });
  });

  describe('Disabled States', () => {
    it('disables input when isStreaming is true', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={true} />
      );

      const input = screen.getByPlaceholderText('Agent is thinking...');
      expect(input).toBeDisabled();
    });

    it('disables input when disabled prop is true', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} disabled={true} />
      );

      const input = screen.getByPlaceholderText('Chat is not available');
      expect(input).toBeDisabled();
    });

    it('disables send button when isStreaming is true', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={true} />
      );

      const sendButton = screen.getByRole('button', { name: 'Ask' });
      expect(sendButton).toBeDisabled();
    });

    it('disables send button when input is empty', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const sendButton = screen.getByRole('button', { name: 'Ask' });
      expect(sendButton).toBeDisabled();
    });

    it('enables send button when input has text', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, 'Test');

      const sendButton = screen.getByRole('button', { name: 'Ask' });
      expect(sendButton).not.toBeDisabled();
    });
  });

  describe('Placeholder Text', () => {
    it('shows normal placeholder when not streaming and not disabled', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      expect(screen.getByPlaceholderText('Ask a question about your data...')).toBeInTheDocument();
    });

    it('shows streaming placeholder when isStreaming is true', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={true} />
      );

      expect(screen.getByPlaceholderText('Agent is thinking...')).toBeInTheDocument();
    });

    it('shows disabled placeholder when disabled is true', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} disabled={true} />
      );

      expect(screen.getByPlaceholderText('Chat is not available')).toBeInTheDocument();
    });
  });

  describe('Web Search Toggle (answer options)', () => {
    const openOptions = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: 'Answer options' }));
    };

    it('offers no web search when globalWebSearchEnabled is false', async () => {
      const user = userEvent.setup();
      render(
        <ChatInput
          onSend={mockOnSend}
          isStreaming={false}
          globalWebSearchEnabled={false}
        />
      );

      await openOptions(user);
      expect(screen.queryByRole('menuitemcheckbox')).not.toBeInTheDocument();
    });

    it('offers no web search when globalWebSearchEnabled is not provided', async () => {
      const user = userEvent.setup();
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      await openOptions(user);
      expect(screen.queryByRole('menuitemcheckbox')).not.toBeInTheDocument();
    });

    it('offers the web search switch in the options menu when globalWebSearchEnabled is true', async () => {
      const user = userEvent.setup();
      render(
        <ChatInput
          onSend={mockOnSend}
          isStreaming={false}
          globalWebSearchEnabled={true}
        />
      );

      await openOptions(user);
      expect(screen.getByRole('menuitemcheckbox', { name: 'Web search' })).toBeInTheDocument();
    });

    it('shows the switch off when webSearchEnabled is false', async () => {
      const user = userEvent.setup();
      render(
        <ChatInput
          onSend={mockOnSend}
          isStreaming={false}
          globalWebSearchEnabled={true}
          webSearchEnabled={false}
        />
      );

      await openOptions(user);
      expect(screen.getByRole('menuitemcheckbox', { name: 'Web search' })).not.toBeChecked();
    });

    it('shows the switch on when webSearchEnabled is true', async () => {
      const user = userEvent.setup();
      render(
        <ChatInput
          onSend={mockOnSend}
          isStreaming={false}
          globalWebSearchEnabled={true}
          webSearchEnabled={true}
        />
      );

      await openOptions(user);
      expect(screen.getByRole('menuitemcheckbox', { name: 'Web search' })).toBeChecked();
    });

    it('calls onToggleWebSearch when the switch is clicked', async () => {
      const user = userEvent.setup();
      const mockOnToggle = vi.fn();

      render(
        <ChatInput
          onSend={mockOnSend}
          isStreaming={false}
          globalWebSearchEnabled={true}
          webSearchEnabled={false}
          onToggleWebSearch={mockOnToggle}
        />
      );

      await openOptions(user);
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'Web search' }));

      expect(mockOnToggle).toHaveBeenCalledTimes(1);
    });

    it('disables the options menu when the chat is disabled', () => {
      const mockOnToggle = vi.fn();

      render(
        <ChatInput
          onSend={mockOnSend}
          isStreaming={false}
          globalWebSearchEnabled={true}
          webSearchEnabled={false}
          onToggleWebSearch={mockOnToggle}
          disabled={true}
        />
      );

      expect(screen.getByRole('button', { name: 'Answer options' })).toBeDisabled();
      expect(mockOnToggle).not.toHaveBeenCalled();
    });

    it('disables the web search switch while streaming', async () => {
      const user = userEvent.setup();
      render(
        <ChatInput
          onSend={mockOnSend}
          isStreaming={true}
          globalWebSearchEnabled={true}
          webSearchEnabled={false}
        />
      );

      await openOptions(user);
      expect(screen.getByRole('menuitemcheckbox', { name: 'Web search' })).toHaveAttribute('aria-disabled', 'true');
    });
  });

  describe('Scope and placeholder', () => {
    it('shows the chat ontology as a fixed scope and in the placeholder', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} ontologyId="o1" ontologyName="Sales" />
      );

      expect(screen.getByPlaceholderText('Ask a follow-up about Sales…')).toBeInTheDocument();
      expect(screen.getByTestId('ask-scope-label')).toHaveTextContent('Asking Sales');
      expect(
        screen.queryByRole('button', { name: 'Change the data this question is asked of' })
      ).not.toBeInTheDocument();
    });
  });

  describe('Deep research and the model (DA4.16, #1394)', () => {
    it('sends the chosen mode, then Standard again', async () => {
      const user = userEvent.setup();
      render(<ChatInput onSend={mockOnSend} isStreaming={false} />);
      await user.click(screen.getByRole('button', { name: 'Answer options' }));
      await user.click(screen.getByRole('menuitemradio', { name: /^Deep research/ }));
      expect(screen.getByText(DEEP_RESEARCH_HINT)).toBeInTheDocument();
      await user.type(screen.getByRole('textbox'), 'Why did cost rise?{Enter}');
      expect(mockOnSend).toHaveBeenCalledWith('Why did cost rise?', 'deep_research');
      expect(screen.queryByText(DEEP_RESEARCH_HINT)).not.toBeInTheDocument();

      await user.type(screen.getByRole('textbox'), 'And in Q2?{Enter}');
      expect(mockOnSend).toHaveBeenLastCalledWith('And in Q2?', 'standard');
    });

    it('names the model of the next question', () => {
      render(<ChatInput onSend={mockOnSend} isStreaming={false} models={{ models: MODELS, selectedId: OPUS.id, onChange: vi.fn() }} />);
      expect(screen.getByRole('button', { name: 'Model: Claude Opus' })).toBeInTheDocument();
    });
  });
});
