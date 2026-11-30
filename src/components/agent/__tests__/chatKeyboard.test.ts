import { shouldSendOnEnter } from '../chatKeyboard';

const enter = { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, repeat: false };
function check(event: typeof enter, expected: boolean, description: string) {
  if (shouldSendOnEnter(event) !== expected) throw new Error(description);
}

check({ ...enter, isComposing: true }, false, 'Enter during composition confirms the candidate');
check({ ...enter, keyCode: 229 }, false, 'WebKit IME confirmation preserves the draft');
check({ ...enter, repeat: true }, false, 'Holding the confirmation key does not send the draft');
check(enter, true, 'A fresh Enter after confirmation sends the message');
check({ ...enter, shiftKey: true }, false, 'Shift+Enter inserts a newline');
check({ ...enter, key: 'a', keyCode: 65 }, false, 'Typing preserves the draft');
