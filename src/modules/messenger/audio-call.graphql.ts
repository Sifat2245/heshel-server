import type { GraphQLContext } from '../../graphql/graphql.types.js';
import { requireViewerAccount } from '../../graphql/viewer-account.js';
import { callHistory } from './audio-call.service.js';

export const audioCallTypeDefs = /* GraphQL */ `
  enum AudioCallOutcome { COMPLETED MISSED DECLINED CANCELED FAILED }

  type AudioCallEntry {
    id: ID!
    callerId: ID!
    outcome: AudioCallOutcome!
    createdAt: String!
    connectedAt: String
    endedAt: String!
  }

  type AudioCallHistory {
    nodes: [AudioCallEntry!]!
    before: ID
  }

  extend type Query {
    directAudioCalls(peerId: ID!, before: ID): AudioCallHistory!
  }
`;

export const audioCallResolvers = {
  Query: {
    directAudioCalls: (_: unknown, { peerId, before }: { peerId: string; before?: string }, context: GraphQLContext) => {
      const { id } = requireViewerAccount(context);
      return callHistory(context.prisma, id, peerId, before);
    },
  },
};
