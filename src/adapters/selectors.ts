/**
 * All Gemini Web DOM selectors in one place, as ordered fallback lists.
 * Google changes the UI periodically; when that happens, fix it here only.
 */
export const GEMINI_SELECTORS = {
  // Quill/Angular rich-text editor inside rich-textarea.
  input: [
    'rich-textarea div.ql-editor[contenteditable="true"]',
    'div.ql-editor[contenteditable="true"]',
    '[role="textbox"][contenteditable="true"]',
    'textarea[aria-label*="Enter a prompt" i]',
  ],

  sendButton: [
    'button[aria-label*="Send message" i]:not([disabled])',
    'button[aria-label="Send" i]:not([disabled])',
    'button[data-test-id="send-button"]:not([disabled])',
    'button.send-button:not([disabled])',
  ],

  stopButton: [
    'button[aria-label*="Stop generating" i]',
    'button[aria-label*="Stop response" i]',
    'button[data-test-id="stop-button"]',
    'button.stop-button',
  ],

  newChatButton: [
    'button[aria-label*="New chat" i]',
    'a[aria-label*="New chat" i]',
    '[data-test-id="new-chat-button"]',
  ],

  // Assistant turn and its text container (thoughts/controls excluded).
  responseTurn: [
    'model-response',
    '[data-test-id*="model-response"]',
    '.model-response',
  ],
  responseText: [
    'message-content',
    '.model-response-text message-content',
    '.model-response-text',
    '.markdown-main-panel',
    '.markdown',
  ],
  responseComplete: [
    '.response-footer.complete',
    'message-actions',
    '.message-actions',
    '.response-container-footer',
  ],
  continueButton: [
    'button[aria-label*="Continue generating" i]',
    'button[data-test-id="continue-generating-button"]',
  ],

  // Content to exclude when reading a response.
  ignoredInAnswer: [
    'model-thoughts',
    '.thoughts-container',
    '.thoughts-content',
    'message-actions',
    '.message-actions',
    '.code-block-decoration',
    '.code-block-header',
    '[data-test-id="code-block-header"]',
    '.response-footer',
    '.response-container-footer',
    'button',
    'mat-icon',
    'svg',
  ],

  signInMarker: [
    'a[href*="accounts.google.com/ServiceLogin"]',
    '[data-test-id="sign-in-button"]',
  ],
} as const;

export function joinSelectors(selectors: readonly string[]): string {
  return selectors.join(', ');
}
