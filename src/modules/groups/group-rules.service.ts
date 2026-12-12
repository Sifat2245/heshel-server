import type { Prisma } from '../../generated/prisma/client.js';
import prisma from '../../lib/prisma.js';
import { groupAdminWhere, lockGroupRow } from './group-visibility.js';

type RulesGroup = { id: string; rulesVersion: number };
type RuleInput = { title: string; body: string };
export type GroupRulesAcceptance = { version: number; ruleIds: string[] };

export const getGroupRules = (group: RulesGroup, db: Prisma.TransactionClient = prisma) =>
  group.rulesVersion === 0 ? Promise.resolve([]) : db.groupRule.findMany({
    where: { groupId: group.id, version: group.rulesVersion },
    orderBy: { position: 'asc' },
    select: { id: true, title: true, body: true },
  });

export async function validateGroupRulesAcceptance(
  tx: Prisma.TransactionClient, group: RulesGroup, acceptance?: GroupRulesAcceptance | null,
) {
  const rules = await getGroupRules(group, tx);
  if (!rules.length) return {};
  const acceptedIds = new Set(Array.isArray(acceptance?.ruleIds) ? acceptance.ruleIds : []);
  if (acceptance?.version !== group.rulesVersion || acceptedIds.size !== rules.length || rules.some(({ id }) => !acceptedIds.has(id))) {
    throw new Error('Review and accept all of the current group rules before joining.');
  }
  return { acceptedRulesVersion: group.rulesVersion, acceptedRulesAt: new Date() };
}

export async function updateGroupRules(userId: string, groupId: string, version: number, input: RuleInput[]) {
  if (input.length > 20) throw new Error('A group can have up to 20 rules.');
  const rules = input.map(({ title, body }) => ({ title: title.trim(), body: body.trim() }));
  if (rules.some(({ title, body }) => !title || title.length > 120 || !body || body.length > 1500)) {
    throw new Error('Each rule needs a title of up to 120 characters and details of up to 1,500 characters.');
  }

  return prisma.$transaction(async (tx) => {
    await lockGroupRow(tx, groupId);
    const group = await tx.group.findFirst({
      where: { id: groupId, status: { in: ['ACTIVE', 'PAUSED'] }, ...groupAdminWhere(userId) },
      select: { id: true, rulesVersion: true },
    });
    if (!group) throw new Error('Only group admins can update the rules of an active group.');
    if (group.rulesVersion !== version) throw new Error('The group rules changed. Reload the rules before editing them again.');
    const rulesVersion = version + 1;
    if (rules.length) {
      await tx.groupRule.createMany({ data: rules.map((rule, position) => ({ ...rule, groupId, position, version: rulesVersion })) });
    }
    await tx.group.update({ where: { id: groupId }, data: { rulesVersion, version: { increment: 1 } } });
    return { rulesVersion, rules: await getGroupRules({ id: groupId, rulesVersion }, tx) };
  });
}
