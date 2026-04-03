/**
 * Generate short unique IDs for projects, profiles, instances.
 */

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function generateId(prefix = 'id', length = 12): string {
  let result = prefix + '_';
  for (let i = 0; i < length; i++) {
    result += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return result;
}

export function projectId(): string {
  return generateId('proj');
}

export function launchProfileId(): string {
  return generateId('prof');
}

export function runningInstanceId(): string {
  return generateId('run');
}
