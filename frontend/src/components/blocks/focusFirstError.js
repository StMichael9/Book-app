// After a failed submit, focus goes to the first field with an error.
export function focusFirstError(root) {
  const field = root?.querySelector('[aria-invalid="true"]');
  field?.focus();
  return Boolean(field);
}
