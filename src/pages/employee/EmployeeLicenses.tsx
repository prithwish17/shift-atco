import { useState } from 'react';
import { format } from 'date-fns';
import { Clock3, Plane, FileStack, GraduationCap, HeartPulse, Radar, Shield, UserRound, UserRoundCheck } from 'lucide-react';
import { DashboardLayout } from '@/components/DashboardLayout';
import { Board, Pill } from '@/components/dashboard/Board';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/contexts/AuthContext';
import { useUserProfile } from '@/hooks/useUsers';
import { buildEmployeeLicenseHealth, getHealthStatusLabel, type LicenseHealthItem } from '@/hooks/useLicenseDashboard';
import { extractTraineeMilestone, formatTraineeDate, getScheduledTraineeMilestone, getTraineeStatusBadgeClass, getTraineeStatusLabel } from '@/lib/traineeMilestones';

const tone = { valid: 'green', expired: 'red', warning: 'amber', info: 'slate' } as const;
const muted = 'text-xs text-gray-500 dark:text-gray-400';
const blueIcon = 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400';
const greenIcon = 'bg-green-100 text-green-600 dark:bg-green-900/40 dark:text-green-400';

function formatDisplayDate(value?: string | null) {
    if (!value) return 'Not available';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : format(parsed, 'd MMM yyyy');
}

function Field({ label, value }: { label: string; value: string | number }) {
    return (
        <div>
            <dt className={muted}>{label}</dt>
            <dd className="mt-1 text-sm font-semibold">{value}</dd>
        </div>
    );
}

function RecordList({ items }: { items: LicenseHealthItem[] }) {
    if (!items.length) return <p className={muted}>No records available.</p>;
    return (
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {items.map(item => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0">
                    <div className="space-y-1">
                        <p className="text-sm font-medium">{item.label}</p>
                        {item.kind === 'medical' && item.subtitle !== 'Medical record synced from backend' && (
                            <p className={muted}>{item.subtitle}</p>
                        )}
                        {item.issueDate && (
                            <p className={muted}>{item.kind === 'medical' ? 'Examined' : 'Issued'} {formatDisplayDate(item.issueDate)}</p>
                        )}
                        {item.expiryDate && <p className={muted}>Valid until {formatDisplayDate(item.expiryDate)}</p>}
                    </div>
                    <Pill tone={tone[item.status]}>{getHealthStatusLabel(item)}</Pill>
                </li>
            ))}
        </ul>
    );
}

export default function EmployeeLicenses() {
    const { user } = useAuth();
    const { profile, isLoading } = useUserProfile(user?.id);
    const [showAllRatings, setShowAllRatings] = useState(false);

    if (isLoading) {
        return (
            <DashboardLayout role="employee">
                <div role="status" className="flex h-64 items-center justify-center">
                    <div className="size-12 animate-spin rounded-full border-b-2 border-primary" />
                    <span className="sr-only">Loading license records</span>
                </div>
            </DashboardLayout>
        );
    }

    const name = profile?.full_name?.trim() || profile?.linked_training_record?.employee_name?.trim() || '';
    const initials = name.split(/\s+/).slice(0, 2).map((part: string) => part[0]).join('').toUpperCase();
    const health = buildEmployeeLicenseHealth(profile);
    const milestone = extractTraineeMilestone(profile?.linked_training_record);
    const scheduled = getScheduledTraineeMilestone(milestone);
    const ratings = health.ratings.filter(rating => showAllRatings || rating.isActive);
    const next = health.watchlist.find(item => item.daysUntil !== null && item.daysUntil >= 0);
    const alerts = health.watchlist.filter(item => item.status === 'warning' || item.status === 'expired');

    return (
        <DashboardLayout role="employee">
            <div className="space-y-4 text-gray-900 [overflow-wrap:anywhere] md:space-y-6 dark:text-gray-100">
                <div className="grid grid-cols-1 gap-4 md:gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
                    <section aria-label="Employee license card" className="relative isolate flex flex-col overflow-hidden rounded-2xl border border-blue-200 bg-gradient-to-br from-white via-blue-50 to-sky-100 text-blue-950 shadow-sm dark:border-slate-600 dark:from-slate-900 dark:via-slate-900 dark:to-blue-950 dark:text-blue-50">
                        <header className="flex items-center justify-between gap-2 border-b-[3px] border-sky-400 bg-[#102f55] px-4 py-3 text-white sm:px-6 sm:py-4">
                            <h1 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider sm:text-sm">
                                <Plane aria-hidden className="size-5 shrink-0" /> Air Traffic Controller License
                            </h1>
                            <span className="hidden text-xs font-semibold tracking-[0.16em] text-sky-200 min-[420px]:block">ATCORA</span>
                        </header>
                        <div className="flex flex-1 items-center gap-4 px-4 py-5 sm:gap-6 sm:px-6 sm:py-6">
                            <Avatar className="aspect-[4/5] h-auto w-[30%] max-w-36 rounded-lg border border-blue-200 bg-white p-1 shadow-sm dark:border-slate-500 dark:bg-slate-800">
                                <AvatarImage className="aspect-auto rounded-md object-cover object-[center_30%]" src={profile?.photo_url || undefined} alt={name || 'Employee'} />
                                <AvatarFallback className="rounded-md bg-blue-100 text-2xl font-semibold text-blue-800 sm:text-4xl dark:bg-slate-700 dark:text-blue-100">
                                    {initials || <UserRound aria-hidden className="size-8" />}
                                </AvatarFallback>
                            </Avatar>
                            <dl className="min-w-0 space-y-2.5 sm:space-y-3 [&_dt]:text-[10px] [&_dt]:font-semibold [&_dt]:uppercase [&_dt]:tracking-widest [&_dt]:text-blue-800/80 dark:[&_dt]:text-blue-200">
                                <div>
                                    <dt>Name</dt>
                                    <dd className="text-lg font-bold leading-tight tracking-tight sm:text-2xl">{name || 'Name unavailable'}</dd>
                                </div>
                                <div>
                                    <dt>Designation</dt>
                                    <dd className="text-sm font-medium sm:text-base">{profile?.designation || profile?.rating_designation || 'Not set'}</dd>
                                </div>
                                <div>
                                    <dt>Department</dt>
                                    <dd className="text-sm font-medium sm:text-base">{profile?.department || 'Not set'}</dd>
                                </div>
                            </dl>
                        </div>
                        <div className="relative border-t border-blue-200/80 px-4 py-3 sm:px-6 sm:py-4 dark:border-blue-800">
                            <svg aria-hidden viewBox="0 0 300 100" preserveAspectRatio="none" className="absolute inset-y-0 right-0 -z-10 h-full w-1/2 fill-none stroke-blue-600/15 dark:stroke-sky-300/20">
                                {Array.from({ length: 18 }, (_, index) => (
                                    <path key={index} d={`M0 105 Q95 ${20 + index * 5} 160 ${55 + index * 2} T310 ${index * 6 - 10}`} />
                                ))}
                            </svg>
                            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-blue-800/80 dark:text-blue-200">License number</p>
                            <p className="mt-1 font-mono text-3xl font-bold leading-tight tracking-wide sm:text-4xl">{health.licenseNumber}</p>
                        </div>
                    </section>

                    <Board title="License Status" icon={<Shield />} iconClass={blueIcon} className="h-auto [&_h2]:whitespace-normal">
                        <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-gray-50 p-3 text-sm font-medium dark:bg-gray-800">
                            Overall readiness
                            <Pill tone={tone[health.overallStatus]}>{health.overallLabel}</Pill>
                        </div>
                        <dl className="grid grid-cols-2 gap-4 md:gap-5">
                            <Field label="Highest rating" value={health.highestRating} />
                            <Field label="Active ratings" value={health.activeRatingsCount} />
                            <Field label="Next expiry" value={next ? formatDisplayDate(next.expiryDate) : 'None scheduled'} />
                            <Field label="Last sync" value={formatDisplayDate(profile?.rating_synced_at)} />
                        </dl>
                        {alerts.length > 0 && (
                            <div className="mt-5 border-t border-gray-100 pt-4 dark:border-gray-800">
                                <h3 className="flex items-center gap-2 text-sm font-semibold">
                                    <Clock3 aria-hidden className="size-4 text-amber-600 dark:text-amber-400" /> Watchlist
                                </h3>
                                <ul className="mt-3 space-y-2">
                                    {alerts.map(item => (
                                        <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                            <span>{item.label}{item.kind === 'license' ? ' license' : item.kind === 'rating' ? ' rating' : ''}</span>
                                            <Pill tone={tone[item.status]}>{getHealthStatusLabel(item)}</Pill>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </Board>
                </div>

                {milestone && (
                    <Board className="h-auto" title="Trainee Milestone" icon={<GraduationCap />} iconClass={blueIcon}>
                        <div className="mb-4 flex flex-wrap gap-2">
                            <Badge variant="outline" className={getTraineeStatusBadgeClass(milestone.status)}>{getTraineeStatusLabel(milestone.status)}</Badge>
                            {scheduled && <Badge variant="outline" className={scheduled.countdownClass}>{scheduled.countdownLabel}</Badge>}
                        </div>
                        <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
                            <Field label="Marked unit" value={milestone.unit || 'Not marked'} />
                            <Field label="Total hours" value={milestone.hours_required ?? '—'} />
                            <Field label="Pre-board" value={formatTraineeDate(milestone.preboard_scheduled_on || milestone.preboard_completed_on)} />
                            <Field label="Board" value={formatTraineeDate(milestone.board_scheduled_on)} />
                        </dl>
                    </Board>
                )}

                <Board title="Operational Ratings" icon={<Radar />} iconClass={blueIcon}
                    className="h-auto [&_h2]:whitespace-normal"
                    extra={health.ratings.some(rating => !rating.isActive) && (
                        <button type="button" onClick={() => setShowAllRatings(value => !value)}
                            className="min-h-11 rounded-lg px-2 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-900/40">
                            {showAllRatings ? 'Active Only' : 'View All'}
                        </button>
                    )}>
                    {!ratings.length && <p className={muted}>No active ratings on record.</p>}
                    <div className="grid gap-3 md:grid-cols-2 md:gap-4">
                        {ratings.map(rating => (
                            <div key={rating.id} className="rounded-xl bg-gray-50 p-4 dark:bg-gray-800/70">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h3 className="text-sm font-semibold md:text-base">{rating.label}</h3>
                                    <Pill tone={tone[rating.status]}>{rating.isActive ? getHealthStatusLabel(rating) : 'Inactive'}</Pill>
                                </div>
                                <p className={`mt-1 ${muted}`}>{rating.subtitle}</p>
                                <dl className="mt-4 grid grid-cols-2 gap-4">
                                    <Field label="Proficiency valid until" value={rating.exemptByAccS ? 'Covered by ACC(S)' : formatDisplayDate(rating.expiryDate)} />
                                    <Field label="Endorsement" value={formatDisplayDate(rating.endorsementDate)} />
                                    <Field label="Last proficiency" value={formatDisplayDate(rating.lastProficiencyDate)} />
                                    <Field label="Instructor" value={rating.lastInstructor || 'Not recorded'} />
                                </dl>
                            </div>
                        ))}
                    </div>
                </Board>

                <div className="grid gap-4 md:grid-cols-2 md:gap-6">
                    <Board title="Compliance" icon={<HeartPulse />} iconClass={greenIcon}>
                        <RecordList items={health.compliance} />
                    </Board>
                    <Board title="Instructor and Examiner Privileges" icon={<UserRoundCheck />} iconClass="bg-purple-100 text-purple-600 dark:bg-purple-900/40 dark:text-purple-400" className="[&_h2]:whitespace-normal">
                        <RecordList items={health.qualifications} />
                    </Board>
                </div>
                <Board className="h-auto" title="License Register" icon={<FileStack />} iconClass={blueIcon}>
                    <RecordList items={health.licenses} />
                </Board>
            </div>
        </DashboardLayout>
    );
}
