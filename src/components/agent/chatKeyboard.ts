type ChatKeyEvent = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'isComposing' | 'keyCode' | 'repeat'>;

export function shouldSendOnEnter(event: ChatKeyEvent): boolean {
  // WebKit can clear isComposing before dispatching the IME confirmation keydown.
  const imeHandled = event.isComposing || event.keyCode === 229;
  return event.key === 'Enter' && !imeHandled && !event.shiftKey && !event.repeat;
}
