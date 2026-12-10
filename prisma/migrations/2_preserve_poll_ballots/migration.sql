-- AlterTable
ALTER TABLE "Poll" ADD COLUMN     "firstVotedAt" TIMESTAMP(3);


-- Preserve the first known vote timestamp for polls with existing ballots.
UPDATE "Poll" AS poll
SET "firstVotedAt" = votes.first_vote
FROM (
    SELECT option."pollId", MIN(vote."createdAt") AS first_vote
    FROM "PollVote" AS vote
    JOIN "PollOption" AS option ON option.id = vote."optionId"
    GROUP BY option."pollId"
) AS votes
WHERE poll.id = votes."pollId";
