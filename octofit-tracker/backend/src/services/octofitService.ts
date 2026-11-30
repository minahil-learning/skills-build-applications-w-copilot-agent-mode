import { Activity, Team, User, Workout } from '../models/index.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const objectIdPattern = /^[a-f\d]{24}$/i;

function isObjectIdArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((memberId) => typeof memberId === 'string' && objectIdPattern.test(memberId));
}

function requestError(message: string, status: number) {
  return Object.assign(new Error(message), { status });
}

export async function listActivities() {
  return Activity.find().lean();
}

export async function createActivity(input: unknown) {
  if (!isRecord(input)) throw requestError('Activity body must be an object', 400);

  const { userId, teamId, type, minutes } = input;
  if (
    typeof userId !== 'string' ||
    !objectIdPattern.test(userId) ||
    typeof teamId !== 'string' ||
    !objectIdPattern.test(teamId) ||
    typeof type !== 'string' ||
    type.trim().length === 0 ||
    typeof minutes !== 'number' ||
    !Number.isFinite(minutes) ||
    minutes < 1
  ) {
    throw requestError('Activity requires valid userId, teamId, type, and minutes', 400);
  }

  const [user, team] = await Promise.all([
    User.exists({ _id: userId }),
    Team.exists({ _id: teamId }),
  ]);
  if (!user || !team) throw requestError('Activity user or team was not found', 404);

  const activity = await Activity.create({
    user: userId,
    team: teamId,
    type: type.trim(),
    minutes,
    points: minutes,
    occurredAt: new Date(),
  });
  return activity.toObject();
}

export async function listTeams() {
  return Team.find().lean();
}

export async function createTeam(input: unknown) {
  if (!isRecord(input)) throw requestError('Team body must be an object', 400);

  const { name, mascot } = input;
  const members = input.members === undefined ? [] : input.members;
  if (
    typeof name !== 'string' ||
    name.trim().length === 0 ||
    typeof mascot !== 'string' ||
    mascot.trim().length === 0 ||
    !isObjectIdArray(members)
  ) {
    throw requestError('Team requires a name, mascot, and valid member IDs', 400);
  }

  const memberIds = [...new Set(members)];
  if (memberIds.length > 0) {
    const existingMembers = await User.find({ _id: { $in: memberIds } }).select('_id');
    if (existingMembers.length !== memberIds.length) {
      throw requestError('One or more team members were not found', 404);
    }
  }

  const team = await Team.create({
    name: name.trim(),
    mascot: mascot.trim(),
    members: memberIds,
  });
  return team.toObject();
}

export async function getLeaderboard() {
  const totals = await Activity.aggregate<{ teamName: string; totalPoints: number }>([
    { $group: { _id: '$team', totalPoints: { $sum: '$points' } } },
    {
      $lookup: {
        from: Team.collection.name,
        localField: '_id',
        foreignField: '_id',
        as: 'team',
      },
    },
    { $unwind: '$team' },
    { $project: { _id: 0, teamName: '$team.name', totalPoints: 1 } },
    { $sort: { totalPoints: -1, teamName: 1 } },
  ]);

  return totals.map(({ teamName, totalPoints }, index) => ({
    teamName,
    totalPoints,
    rank: index + 1,
  }));
}

export async function suggestWorkouts(userEmail: string) {
  const user = await User.findOne({ email: userEmail.trim().toLowerCase() }).lean();
  if (!user) throw requestError('User was not found', 404);

  const [activities, workouts] = await Promise.all([
    Activity.find({ user: user._id }).sort({ occurredAt: -1 }).lean(),
    Workout.find().lean(),
  ]);
  const goal = user.fitnessGoal.trim().toLowerCase();
  const focusByActivityType: Record<string, string> = {
    run: 'endurance',
    running: 'endurance',
    cycle: 'endurance',
    cycling: 'endurance',
    walk: 'mobility',
    walking: 'mobility',
    strength: 'strength',
  };

  const rankedWorkouts = workouts.map((workout) => {
    const focus = workout.focus.trim().toLowerCase();
    const matchingActivities = activities.filter((activity) => {
      const activityType = activity.type.trim().toLowerCase();
      return (focusByActivityType[activityType] ?? activityType) === focus;
    });
    const matchesGoal = focus === goal;
    return {
      workout,
      matchingActivities,
      matchesGoal,
      score: matchingActivities.length + (matchesGoal ? 2 : 0),
    };
  });

  rankedWorkouts.sort((left, right) =>
    right.score - left.score || left.workout.title.localeCompare(right.workout.title),
  );
  const best = rankedWorkouts[0];
  if (!best) return [];

  const reasons = [];
  if (best.matchesGoal) reasons.push(`${user.fitnessGoal} fitness goal`);
  if (best.matchingActivities.length > 0) reasons.push(`${best.matchingActivities[0].type} activity pattern`);
  const reason = reasons.length > 0
    ? `Recommended to support your ${reasons.join(' and ')}.`
    : `Recommended based on available workouts for your ${user.fitnessGoal} goal.`;

  return [{ ...best.workout, reason }];
}

export { User };
