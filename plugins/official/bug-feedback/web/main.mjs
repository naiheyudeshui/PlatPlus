import {mountFeedbackForm} from '/platform/web/shell/feedbackForm.mjs';

export function mount(container, {hostService, state}) {
  return mountFeedbackForm(container, {
    state, submitFeedback: payload => hostService('feedback.submit', payload),
  });
}
