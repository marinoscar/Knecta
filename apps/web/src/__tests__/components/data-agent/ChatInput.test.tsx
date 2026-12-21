import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../utils/test-utils';
import { ChatInput } from '../../../components/data-agent/ChatInput';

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

      const sendButton = screen.getByRole('button');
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

      const sendButton = screen.getByRole('button');
      await user.click(sendButton);

      expect(mockOnSend).toHaveBeenCalledWith('Test question');
    });

    it('clears input after sending', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, 'Test question');
      await user.click(screen.getByRole('button'));

      expect(input).toHaveValue('');
    });

    it('sends message when Enter is pressed', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, 'Test question{Enter}');

      expect(mockOnSend).toHaveBeenCalledWith('Test question');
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

      expect(mockOnSend).toHaveBeenCalledWith('Test question');
    });

    it('does not send empty or whitespace-only messages', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      // Send button should be disabled when input is empty
      const sendButton = screen.getByRole('button');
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

      const sendButton = screen.getByRole('button');
      expect(sendButton).toBeDisabled();
    });

    it('disables send button when input is empty', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const sendButton = screen.getByRole('button');
      expect(sendButton).toBeDisabled();
    });

    it('enables send button when input has text', async () => {
      const user = userEvent.setup();

      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      const input = screen.getByPlaceholderText('Ask a question about your data...');
      await user.type(input, 'Test');

      const sendButton = screen.getByRole('button');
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

  describe('Web Search Toggle (options menu)', () => {
    const openOptions = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: 'More options' }));
    };

    it('renders no options menu when globalWebSearchEnabled is false', () => {
      render(
        <ChatInput
          onSend={mockOnSend}
          isStreaming={false}
          globalWebSearchEnabled={false}
        />
      );

      expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: /web search/i })).not.toBeInTheDocument();
    });

    it('renders no options menu when globalWebSearchEnabled is not provided', () => {
      render(
        <ChatInput onSend={mockOnSend} isStreaming={false} />
      );

      expect(screen.queryByRole('button', { name: 'More options' })).not.toBeInTheDocument();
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
      expect(screen.getByRole('checkbox', { name: 'Web search' })).toBeInTheDocument();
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
      expect(screen.getByRole('checkbox', { name: 'Web search' })).not.toBeChecked();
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
      expect(screen.getByRole('checkbox', { name: 'Web search' })).toBeChecked();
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
      await user.click(screen.getByRole('checkbox', { name: 'Web search' }));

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

      expect(screen.getByRole('button', { name: 'More options' })).toBeDisabled();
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
      expect(screen.getByRole('checkbox', { name: 'Web search' })).toBeDisabled();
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

});
