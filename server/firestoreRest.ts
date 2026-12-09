import {
  CommitWriteOp,
  pgCommit,
  pgGetDoc,
  pgListCollection,
  pgQueryArrayContains,
} from './pgStore.ts';

export type { CommitWriteOp };

export async function fsGetDoc<T = Record<string, any>>(_idToken: string, docPath: string): Promise<T | null> {
  return pgGetDoc<T>(docPath);
}

export async function fsQueryCollectionByArrayContains<T = Record<string, any>>(
  _idToken: string,
  collectionPath: string,
  fieldPath: string,
  value: string,
): Promise<T[]> {
  return pgQueryArrayContains<T>(collectionPath, fieldPath, value);
}

export async function fsListCollection<T = Record<string, any>>(
  _idToken: string,
  collectionPath: string,
  _pageSize = 300,
): Promise<T[]> {
  return pgListCollection<T>(collectionPath);
}

export async function fsCommit(_idToken: string, ops: CommitWriteOp[]): Promise<void> {
  return pgCommit(ops);
}
