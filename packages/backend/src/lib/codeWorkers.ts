export const WORKER_SLOTS = { research: 'codeResearch', coding: 'codeCoding', documents: 'codeDocuments', operations: 'codeOperations', review: 'codeReview' } as const
export const WORKER_ROLES = ['research', 'coding', 'documents', 'operations', 'review'] as const
export type WorkerRole = typeof WORKER_ROLES[number]
