// Example content for the template picker, the QA gallery, and the sign-in showcase.
// Personas are fictional. Images are Unsplash photos served from images.unsplash.com.
const photo = (id, width, height) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${width}&h=${height}&q=75`;
const face = (id) => photo(id, 160, 160);
const inDays = (days, hourUtc = 13) => {
  const date = new Date(Date.now() + days * 86400000);
  date.setUTCHours(hourUtc, 30, 0, 0);
  return date.toISOString();
};
const call = (minutes, extra = {}) => ({ type: 'booking', availability: { durationMinutes: minutes }, location: 'Google Meet', ...extra });
const quote = (title, role, copy, faceId) => ({ type: 'testimonial', title, role, copy, imageUrl: face(faceId), rating: 5 });

const SELL_EXAMPLES = {
  launch: {
    name: 'Aarav Mehta',
    description: 'I help engineers and analysts land product roles. Eight years in product at two Indian startups.',
    avatar: face('1500648767791-00dcc994a43e'),
    badge: 'Career coach · ex-product lead',
    highlights: [{ value: '48k', label: 'followers' }, { value: '1,200+', label: 'calls done' }, { value: '4.9★', label: 'rating' }],
    socials: ['LinkedIn', 'Instagram', 'YouTube'],
    blocks: [
      call(30, { sectionTitle: 'Work with me', title: 'Resume and LinkedIn teardown', copy: 'We rewrite your resume and profile live, line by line, until recruiters reply.', imageUrl: photo('1499750310107-5fef28a66643', 800, 450), access: 'paid', price: '999', compareAtPrice: '1499', badge: 'Most popular', featured: true, points: 'Line-by-line resume rewrite\nLinkedIn headline and about section\nRecording and notes after the call', ctaLabel: 'Book my teardown' }),
      { type: 'download', sectionTitle: 'Work with me', title: 'The PM interview playbook', copy: '120 pages of frameworks, real questions, and model answers.', imageUrl: photo('1544716278-ca5e3f4abd8c', 400, 400), access: 'paid', price: '499', compareAtPrice: '799', badge: 'Bestseller', fileName: 'pm-playbook.pdf' },
      { type: 'webinar', sectionTitle: 'Work with me', title: 'Break into product: live Q&A', copy: 'Ask me anything about switching into product management.', access: 'free', startsAt: inDays(6), timezone: 'Asia/Kolkata', capacity: 200 },
      { type: 'download', sectionTitle: 'Work with me', title: '25 PM interview questions', copy: 'The questions I get asked about most, with notes.', access: 'lead', fileName: 'questions.pdf' },
      quote('Riya S.', 'PM at a fintech startup', 'The teardown got me four interview calls in two weeks. Worth ten times the price.', '1580489944761-15a19d654956'),
      quote('Karan M.', 'Associate PM', 'The playbook was the only prep I needed. Clear, practical, no fluff.', '1599566150163-29194dcaad36'),
      quote('Sneha P.', 'Analyst to PM', 'Honest feedback, kindly delivered. I finally understood what recruiters look for.', '1531123897727-8f129e1688ce'),
    ].map((block, index) => index >= 4 ? { ...block, sectionTitle: 'What people say' } : block),
  },
  mentor: {
    name: 'Priya Nair',
    description: 'Senior product designer. I review portfolios and help designers get hired.',
    avatar: face('1607746882042-944635dfe10e'),
    badge: 'Top mentor · 640+ sessions',
    highlights: [{ value: '4.9★', label: '312 reviews' }, { value: '640+', label: 'sessions' }, { value: '< 24h', label: 'reply time' }],
    socials: ['LinkedIn', 'Instagram', 'Website'],
    blocks: [
      call(45, { sectionTitle: 'Book a session', title: 'Portfolio review', copy: 'Detailed feedback on case studies, storytelling, and visual craft.', access: 'paid', price: '1299', badge: 'Most booked' }),
      call(15, { sectionTitle: 'Book a session', title: 'Quick career chat', copy: 'Ask anything: switching roles, salaries, or your next step.', access: 'paid', price: '299' }),
      call(60, { sectionTitle: 'Book a session', title: 'Mock design interview', copy: 'A real whiteboard challenge, then a debrief with written notes.', access: 'paid', price: '1999', compareAtPrice: '2499', badge: 'New' }),
      { type: 'download', sectionTitle: 'Resources', title: 'Case study template for Figma', copy: 'The structure I recommend to every mentee.', imageUrl: photo('1561070791-2526d30994b5', 400, 400), access: 'paid', price: '699', compareAtPrice: '999', fileName: 'case-study.fig' },
      { type: 'download', sectionTitle: 'Resources', title: 'Portfolio checklist', copy: '32 things hiring managers notice in the first minute.', access: 'lead', fileName: 'checklist.pdf' },
      { ...quote('Aditya R.', 'Product designer', 'Two sessions with Priya and my portfolio finally told a story. Got the offer!', '1506277886164-e25aa3f4ef7f'), sectionTitle: 'Reviews' },
      { ...quote('Meghna K.', 'UX designer', 'Sharp, specific, and generous with her time. Best money I spent this year.', '1573496359142-b8d87734a5a2'), sectionTitle: 'Reviews' },
    ],
  },
  arena: {
    name: 'Rohan Kapoor',
    description: 'Strength coach. No-nonsense training for people with busy lives.',
    avatar: face('1552058544-f2b08422138a'),
    cover: photo('1534438327276-14e5300c3a48', 900, 1200),
    badge: 'Certified strength coach',
    highlights: [{ value: '210k', label: 'followers' }, { value: '3,400+', label: 'clients' }, { value: '12 wk', label: 'programs' }],
    socials: ['Instagram', 'YouTube', 'WhatsApp'],
    blocks: [
      { type: 'course', sectionTitle: 'Programs', title: 'SHRED 12: home program', copy: '12 weeks of home workouts and a flexible diet plan, with a video for every exercise.', imageUrl: photo('1541534741688-6078c6bfb5c5', 800, 450), access: 'paid', url: 'https://example.com/shred', price: '2999', compareAtPrice: '4999', badge: 'Most popular', featured: true, points: 'Plans for 3, 4, or 5 days a week\nVideo demo for every exercise\nVeg and non-veg meal plans\nPrivate WhatsApp community', ctaLabel: 'Start SHRED 12' },
      call(20, { sectionTitle: 'Programs', title: 'Form check call', copy: 'Send a video, then we fix your squat, deadlift, and bench together.', access: 'paid', price: '799', location: 'Video call' }),
      { type: 'download', sectionTitle: 'Programs', title: 'Macro calculator', copy: 'The spreadsheet I use with clients. Works on your phone.', imageUrl: photo('1583454110551-21f2fa2afe61', 400, 400), access: 'paid', price: '349', fileName: 'macros.xlsx' },
      { type: 'download', sectionTitle: 'Programs', title: '7-day starter plan', copy: 'A free week of workouts to see if my style suits you.', access: 'lead', fileName: 'starter.pdf' },
      { ...quote('Vikram S.', 'Lost 14 kg', 'I tried every app. SHRED 12 is the first plan I actually finished.', '1506794778202-cad84cf45f1d'), sectionTitle: 'Results' },
      { ...quote('Pooja D.', 'First pull-up at 34', 'Rohan’s form checks changed everything. Strong, no injuries, no excuses.', '1508214751196-bcfd4ca60f91'), sectionTitle: 'Results' },
    ],
  },
  masterclass: {
    name: 'Neha Sharma',
    description: 'Personal finance educator. Making money simple for first-time investors.',
    avatar: face('1573497019940-1c28c88b4f3e'),
    cover: photo('1512820790803-83ca734da794', 900, 500),
    badge: 'Finance educator · 9 years',
    highlights: [{ value: '18,000', label: 'students' }, { value: '4.8★', label: 'course rating' }, { value: '1.2M', label: 'subscribers' }],
    socials: ['YouTube', 'Instagram', 'LinkedIn'],
    blocks: [
      { type: 'course', sectionTitle: 'The flagship course', title: 'Money Mastery: a six-week cohort', copy: 'Budgeting, emergency funds, mutual funds, and your first portfolio, with a live class every week.', imageUrl: photo('1579621970563-ebec7560ff3e', 800, 450), access: 'paid', url: 'https://example.com/cohort', price: '7999', compareAtPrice: '11999', badge: '40 seats left', featured: true, points: 'Six live classes with recordings\nTemplates for budgets and goals\nA portfolio review in week six\nCertificate of completion', ctaLabel: 'Reserve my seat' },
      { type: 'webinar', sectionTitle: 'Start here', title: 'Invest your first ₹10,000', copy: 'A free live class for complete beginners.', access: 'free', startsAt: inDays(4), timezone: 'Asia/Kolkata', capacity: 500 },
      { type: 'download', sectionTitle: 'Start here', title: 'The budget planner', copy: 'The Google Sheet my students use to track every rupee.', imageUrl: photo('1554224155-6726b3ff858f', 400, 400), access: 'paid', price: '299', compareAtPrice: '499', badge: 'Bestseller', fileName: 'budget-planner.xlsx' },
      call(60, { sectionTitle: 'Start here', title: 'One-on-one money review', copy: 'We look at your income, goals, and investments together.', access: 'paid', price: '1999' }),
      { ...quote('Arjun T.', 'Cohort 12', 'I finally have an emergency fund and a plan. Neha explains things like a friend would.', '1519085360753-af0119f7cbe7'), sectionTitle: 'Student stories' },
      { ...quote('Divya L.', 'Cohort 13', 'The live classes kept me accountable. Best course I have bought, period.', '1438761681033-6461ffad8d80'), sectionTitle: 'Student stories' },
    ],
  },
  shelf: {
    name: 'Kabir Rao',
    description: 'Travel photographer. Presets and guides from 40 countries.',
    avatar: face('1506794778202-cad84cf45f1d'),
    cover: photo('1470770841072-f978cf4d019e', 900, 400),
    badge: 'Shot for travel brands',
    highlights: [{ value: '95k', label: 'followers' }, { value: '8,000+', label: 'presets sold' }, { value: '40', label: 'countries' }],
    socials: ['Instagram', 'YouTube', 'Website'],
    blocks: [
      { type: 'download', sectionTitle: 'Shop', title: 'Monsoon presets (12)', copy: 'Moody greens and soft skies for Lightroom mobile and desktop.', imageUrl: photo('1500530855697-b586d89ba3ee', 600, 600), access: 'paid', price: '799', compareAtPrice: '1299', badge: 'Bestseller', fileName: 'monsoon.zip' },
      { type: 'download', sectionTitle: 'Shop', title: 'Street photography field guide', copy: '90 pages on light, timing, and talking to strangers.', imageUrl: photo('1502920917128-1aa500764cbd', 600, 600), access: 'paid', price: '499', fileName: 'field-guide.pdf' },
      { type: 'course', sectionTitle: 'Shop', title: 'Lightroom from zero', copy: 'Edit like a pro in one weekend.', imageUrl: photo('1516035069371-29a1b244cc32', 600, 600), access: 'paid', url: 'https://example.com/lightroom', price: '2499', compareAtPrice: '3499', badge: 'New' },
      { type: 'download', sectionTitle: 'Shop', title: '3 free starter presets', copy: 'Try my edits before you buy.', imageUrl: photo('1452587925148-ce544e77e70d', 600, 600), access: 'lead', fileName: 'starter.zip' },
      call(30, { sectionTitle: 'Work with me', title: 'Portfolio critique', copy: 'Honest notes on your best 20 photos.', access: 'paid', price: '1499' }),
      { ...quote('Tanya B.', 'Hobbyist photographer', 'The monsoon pack is all I use now. My feed has never looked this good.', '1517841905240-472988babdf9'), sectionTitle: 'Work with me' },
    ],
  },
  bloom: {
    name: 'Ananya Iyer',
    description: 'Yoga and breathwork teacher. Gentle practices for busy minds.',
    avatar: face('1534528741775-53994a69daeb'),
    cover: photo('1506126613408-eca07ce68773', 900, 500),
    badge: 'RYT-500 yoga teacher',
    highlights: [{ value: '6 yrs', label: 'teaching' }, { value: '2,500+', label: 'students' }, { value: '4.9★', label: 'reviews' }],
    socials: ['Instagram', 'YouTube', 'WhatsApp'],
    blocks: [
      { type: 'webinar', sectionTitle: 'Live classes', title: 'Sunday morning flow', copy: 'A gentle 60-minute class to start your week. All levels welcome.', imageUrl: photo('1575052814086-f385e2e2ad1b', 800, 450), access: 'paid', price: '199', compareAtPrice: '299', badge: 'Every Sunday', featured: true, startsAt: inDays(3, 1), timezone: 'Asia/Kolkata', capacity: 60, points: 'Live on Zoom, camera optional\nReplay for seven days\nBreathwork cool-down', ctaLabel: 'Save my mat' },
      call(60, { sectionTitle: 'Live classes', title: 'Private session', copy: 'A practice built around your body, goals, and schedule.', access: 'paid', price: '1500', location: 'Zoom or in person' }),
      { type: 'course', sectionTitle: 'Practice at home', title: 'Beginner yoga series', copy: 'Ten short classes to build a daily habit.', imageUrl: photo('1544367567-0f2fcb009e0b', 400, 400), access: 'paid', url: 'https://example.com/series', price: '1299', compareAtPrice: '1999' },
      { type: 'download', sectionTitle: 'Practice at home', title: '30-day breathwork journal', copy: 'Five minutes a day, written prompts included.', access: 'lead', fileName: 'journal.pdf' },
      { ...quote('Shreya M.', 'Student for 2 years', 'Sundays with Ananya are the calmest hour of my week.', '1567532939604-b6b5b0db2604'), sectionTitle: 'Kind words' },
      { ...quote('Nikhil V.', 'Desk worker', 'My back pain is gone after six weeks of the beginner series.', '1599566150163-29194dcaad36'), sectionTitle: 'Kind words' },
    ],
  },
  spotlight: {
    name: 'Zoya Khan',
    description: 'Lifestyle creator. Fashion, travel, and honest reviews from Mumbai.',
    avatar: face('1544005313-94ddf0286df2'),
    badge: 'Lifestyle creator · Mumbai',
    highlights: [{ value: '850k', label: 'followers' }, { value: '12M', label: 'monthly views' }, { value: '60+', label: 'brand partners' }],
    socials: ['Instagram', 'YouTube', 'TikTok', 'Threads'],
    blocks: [
      { type: 'download', sectionTitle: 'Shop my stuff', title: 'My Lightroom presets', copy: 'The exact edits from my feed, for phone and desktop.', imageUrl: photo('1490750967868-88aa4486c946', 800, 450), access: 'paid', price: '599', compareAtPrice: '999', badge: 'Bestseller', featured: true, fileName: 'zoya-presets.zip', points: '15 presets, mobile and desktop\nOne-tap install video\nFree updates forever', ctaLabel: 'Get my presets' },
      call(45, { sectionTitle: 'Shop my stuff', title: 'Content strategy call', copy: 'A growth plan for your niche, made together.', access: 'paid', price: '2499', badge: 'Limited seats' }),
      { type: 'affiliate', sectionTitle: 'Shop my stuff', title: 'My everyday camera kit', copy: 'Everything I shoot with.', imageUrl: photo('1516035069371-29a1b244cc32', 400, 400), url: 'https://example.com/kit', disclosure: 'I earn a commission if you buy.' },
      { type: 'download', sectionTitle: 'For brands', title: 'Media kit 2027', copy: 'Rates, audience, and past campaigns.', access: 'lead', fileName: 'media-kit.pdf' },
      { ...quote('Ira P.', 'Bought the presets', 'Installed in a minute and my photos instantly look like hers. Obsessed!', '1494790108377-be9c29b29330'), sectionTitle: 'Love notes' },
    ],
  },
  terminal: {
    name: 'Dev Patel',
    description: 'Full-stack developer. I teach system design without the jargon.',
    avatar: face('1507003211169-0a1dd7228f2d'),
    badge: 'Senior engineer · 10 years',
    highlights: [{ value: '320k', label: 'subscribers' }, { value: '14k', label: 'students' }, { value: '4.9★', label: 'rating' }],
    socials: ['YouTube', 'LinkedIn', 'X'],
    blocks: [
      { type: 'course', sectionTitle: 'Courses', title: 'System design, the practical way', copy: 'Design the systems you use every day, step by step, with real trade-offs.', imageUrl: photo('1498050108023-c5249f4df085', 800, 450), access: 'paid', url: 'https://example.com/system-design', price: '3999', compareAtPrice: '5999', badge: 'Most popular', featured: true, points: '40 lessons, 11 hours of video\nFeeds, payments, chat, and search\nInterview question bank\nLifetime updates', ctaLabel: 'Enroll now' },
      { type: 'webinar', sectionTitle: 'Courses', title: 'Build a SaaS in a weekend', copy: 'Live build: auth, billing, and deploy in three hours.', access: 'paid', price: '499', startsAt: inDays(9), timezone: 'Asia/Kolkata', capacity: 300 },
      call(45, { sectionTitle: 'One-on-one', title: 'Code review call', copy: 'I review your repo and we fix the worst parts together.', access: 'paid', price: '1499' }),
      call(60, { sectionTitle: 'One-on-one', title: 'Mock system design interview', copy: 'A realistic round with a written scorecard.', access: 'paid', price: '2499', badge: 'New' }),
      { type: 'download', sectionTitle: 'One-on-one', title: 'Backend roadmap 2027', copy: 'A free Notion roadmap from zero to senior.', access: 'lead', fileName: 'roadmap.pdf' },
      { ...quote('Rahul G.', 'SDE 2', 'Cleared my system design round on the first attempt. The case studies are gold.', '1560250097-0b93528c311a'), sectionTitle: 'From students' },
      { ...quote('Ankita J.', 'Backend engineer', 'Dev explains trade-offs better than any book I have read.', '1531123897727-8f129e1688ce'), sectionTitle: 'From students' },
    ],
  },
  kitchen: {
    name: 'Meera Joshi',
    description: 'Home cook. Weeknight Indian recipes in 30 minutes or less.',
    avatar: face('1546961329-78bef0414d7c'),
    cover: photo('1556911220-bff31c812dba', 900, 500),
    badge: 'Home chef · 2 cookbooks',
    highlights: [{ value: '1.4M', label: 'followers' }, { value: '500+', label: 'recipes' }, { value: '4.9★', label: 'ebook rating' }],
    socials: ['Instagram', 'YouTube', 'WhatsApp'],
    blocks: [
      { type: 'download', sectionTitle: 'Cookbooks', title: '30-minute dinners', copy: '75 weeknight recipes with step photos and grocery lists.', imageUrl: photo('1504674900247-0877df9cc836', 800, 450), access: 'paid', price: '349', compareAtPrice: '599', badge: 'Bestseller', featured: true, fileName: 'dinners.pdf', points: '75 recipes with step photos\nWeekly meal plans and grocery lists\nVeg, vegan, and Jain options', ctaLabel: 'Get the cookbook' },
      { type: 'download', sectionTitle: 'Cookbooks', title: 'Healthy lunchboxes', copy: '40 recipes kids actually finish.', imageUrl: photo('1490645935967-10de6ba17061', 600, 600), access: 'paid', price: '249', fileName: 'lunchbox.pdf' },
      { type: 'download', sectionTitle: 'Cookbooks', title: '7 high-protein salads', copy: 'A free mini cookbook.', imageUrl: photo('1512621776951-a57141f2eefd', 600, 600), access: 'lead', fileName: 'salads.pdf' },
      { type: 'webinar', sectionTitle: 'Cook with me', title: 'Live: South Indian breakfast', copy: 'Dosa, chutney, and sambar from scratch, cooked together.', access: 'paid', price: '299', startsAt: inDays(5, 4), timezone: 'Asia/Kolkata', capacity: 100, badge: 'Few spots left' },
      call(30, { sectionTitle: 'Cook with me', title: 'Weekly menu planning', copy: 'A menu built around your family’s tastes and budget.', access: 'paid', price: '999' }),
      { ...quote('Lakshmi N.', 'Mother of two', 'My kids ask for the lunchbox recipes by name. That never happens!', '1607746882042-944635dfe10e'), sectionTitle: 'Cook with me' },
    ],
  },
};

// Examples for the first templates (hidden from the picker, kept for saved pages and QA).
const LEGACY_EXAMPLES = {
  'after-hours': {
    name: 'Maya Vale', description: 'Producer and DJ', cover: 'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'TikTok', 'Spotify', 'YouTube'],
    blocks: [{ type: 'podcast', title: 'After hours radio', copy: 'Late-night selections and conversations.', sectionTitle: 'Listen', imageUrl: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'video', title: 'Live at the studio', copy: 'A session from last weekend.', sectionTitle: 'Watch', imageUrl: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'paper-editorial': {
    name: 'Nina Park', description: 'Photographer and writer', cover: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1508214751196-bcfd4ca60f91?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Substack', 'Website'],
    blocks: [{ type: 'image', title: 'Selected stories', copy: 'Portraits and places, collected.', sectionTitle: 'Selected work', imageUrl: 'https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'product', title: 'Print editions', copy: 'A small selection from the archive.', sectionTitle: 'Print shop', imageUrl: 'https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'gallery-noir': {
    name: 'Ari Sol', description: 'Visual artist', cover: 'https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Website', 'Substack'],
    blocks: [{ type: 'image', title: 'Selected work', copy: 'Recent paintings and installations.', sectionTitle: 'Gallery', imageUrl: 'https://images.unsplash.com/photo-1493106641515-6b5631de4bb9?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'image', title: 'Studio notes', copy: 'A record of work in progress.', sectionTitle: 'Gallery', imageUrl: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'studio-orange': {
    name: 'Lena Ortiz', description: 'Ceramic artist', cover: '',
    avatar: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'TikTok', 'Website'],
    blocks: [{ type: 'product', title: 'The new collection', copy: 'Objects made for everyday rituals.', sectionTitle: 'Shop', imageUrl: 'https://images.unsplash.com/photo-1578749556568-bc2c40e68b61?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'video', title: 'Inside the studio', copy: 'A look at the making process.', sectionTitle: 'In the studio', imageUrl: 'https://images.unsplash.com/photo-1493106641515-6b5631de4bb9?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'soft-focus': {
    name: 'Sofia Reed', description: 'Movement coach', cover: 'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1488426862026-3ee34a7d66df?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'TikTok', 'Website'],
    blocks: [{ type: 'course', title: 'Move with me', copy: 'Short practices for every day.', sectionTitle: 'Classes', imageUrl: 'https://images.unsplash.com/photo-1518611012118-696072aa579a?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'booking', title: 'Private sessions', copy: 'Find a time for one-to-one coaching.', sectionTitle: 'Work together' }],
  },
  'field-notes': {
    name: 'June Albright', description: 'Garden designer', cover: 'https://images.unsplash.com/photo-1485955900006-10f4d324d411?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1508214751196-bcfd4ca60f91?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Website', 'Substack'],
    blocks: [{ type: 'image', title: 'Seasonal journal', copy: 'Notes from gardens through the year.', sectionTitle: 'Journal', imageUrl: 'https://images.unsplash.com/photo-1497250681960-ef046c08a56e?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'booking', title: 'Garden visits', copy: 'Plan a consultation for your space.', sectionTitle: 'Consultations' }],
  },
  'blue-hour': {
    name: 'Asha Miles', description: 'Independent musician', cover: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Spotify', 'YouTube', 'Instagram'],
    blocks: [{ type: 'podcast', title: 'Listen to the latest', copy: 'New music and live recordings.', sectionTitle: 'Listen', imageUrl: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'link', title: 'Upcoming shows', copy: 'Dates, tickets, and venue details.', sectionTitle: 'On stage' }],
  },
  'clean-mono': {
    name: 'Kai Nakamura', description: 'Independent designer', cover: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['LinkedIn', 'Website', 'Instagram'],
    blocks: [{ type: 'image', title: 'Selected projects', copy: 'A focused collection of recent work.', sectionTitle: 'Work', imageUrl: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'booking', title: 'Start a project', copy: 'Book a short introductory call.', sectionTitle: 'Contact' }],
  },
  afterglow: {
    name: 'Sol Reyes', description: 'Photographer and art director', cover: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=1400&h=1000&q=80',
    avatar: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=180&h=180&q=80',
    socials: ['Instagram', 'X', 'Website'],
    blocks: [{ type: 'image', title: 'Night studies', copy: 'A collection of portraits and live moments.', sectionTitle: 'Selected work', imageUrl: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=720&h=520&q=80' }, { type: 'booking', title: 'Book a shoot', copy: 'Tell me what you are making.', sectionTitle: 'Work together' }],
  },
  voltage: {
    name: 'Noah Kim', description: 'Designer, maker, and music fan', cover: 'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?auto=format&fit=crop&w=1400&h=1000&q=80',
    avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=180&h=180&q=80',
    socials: ['Instagram', 'Spotify', 'YouTube'],
    blocks: [{ type: 'link', title: 'Tools for creative teams', copy: 'A small set of things I have been building.', sectionTitle: 'On the internet' }, { type: 'video', title: 'Studio session', copy: 'A look at the latest work in progress.', sectionTitle: 'Watch', imageUrl: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=720&h=520&q=80' }],
  },
  'petal-press': {
    name: 'Alma Flores', description: 'Florist and image maker', cover: '',
    avatar: 'https://images.unsplash.com/photo-1488426862026-3ee34a7d66df?auto=format&fit=crop&w=180&h=180&q=80',
    socials: ['Instagram', 'Substack', 'Website'],
    blocks: [{ type: 'image', title: 'Season in bloom', copy: 'Color and shape from the flower studio.', sectionTitle: 'Recent work', imageUrl: 'https://images.unsplash.com/photo-1490750967868-88aa4486c946?auto=format&fit=crop&w=720&h=520&q=80' }, { type: 'product', title: 'The weekly arrangement', copy: 'A fresh arrangement, made to order.', sectionTitle: 'The flower shop', imageUrl: 'https://images.unsplash.com/photo-1525310072745-f49212b5ac6d?auto=format&fit=crop&w=720&h=520&q=80' }],
  },
  'open-folio': {
    name: 'Alex Morgan', description: 'Independent designer and creative partner', cover: '',
    avatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=180&h=180&q=80',
    socials: ['LinkedIn', 'Website', 'Instagram'],
    blocks: [{ type: 'image', title: 'Northstar identity', copy: 'Brand direction and a digital home.', sectionTitle: 'Selected work', imageUrl: 'https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=720&h=520&q=80' }, { type: 'booking', title: 'Discuss a project', copy: 'A short conversation to see if we fit.', sectionTitle: 'Availability' }],
  },
  'portrait-stage': {
    name: 'Rebecca Taylor', description: 'Fitness coach', cover: 'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'TikTok', 'X', 'Website'],
    blocks: [{ type: 'course', title: 'Train with me', copy: 'Strong, simple plans for real life.', sectionTitle: 'Training', imageUrl: 'https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'video', title: 'Latest workouts', copy: 'New sessions for home and gym.', sectionTitle: 'Watch', imageUrl: 'https://images.unsplash.com/photo-1518611012118-696072aa579a?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'booking', title: 'Book a session', copy: 'Choose a time to train together.', sectionTitle: 'Work with me' }],
  },
  'atelier-objects': {
    name: 'Eloise Laurent', description: 'Ceramicist and maker', cover: 'https://images.unsplash.com/photo-1493106641515-6b5631de4bb9?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1488426862026-3ee34a7d66df?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Website', 'Substack'],
    blocks: [{ type: 'product', title: 'The new collection', copy: 'Small-batch pieces from the studio.', sectionTitle: 'Objects', imageUrl: 'https://images.unsplash.com/photo-1578749556568-bc2c40e68b61?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'image', title: 'Made by hand', copy: 'A closer look at the materials.', sectionTitle: 'At the atelier', imageUrl: 'https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'listening-room': {
    name: 'Rory Ellis', description: 'Songwriter and producer', cover: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Spotify', 'Apple Podcasts', 'Instagram'],
    blocks: [{ type: 'podcast', title: 'Listen to the record', copy: 'A new collection of songs.', sectionTitle: 'Listen', imageUrl: 'https://images.unsplash.com/photo-1511379938547-c1f69419868d?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'video', title: 'Notes from the studio', copy: 'How the tracks came together.', sectionTitle: 'Watch', imageUrl: 'https://images.unsplash.com/photo-1516280440614-37939bbacd81?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
  'field-journal': {
    name: 'Samira Khan', description: 'Travel photographer', cover: 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=560&h=760&q=75',
    avatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=160&h=160&q=75',
    socials: ['Instagram', 'Website', 'Substack'],
    blocks: [{ type: 'image', title: 'Travel stories', copy: 'Photographs and notes from the road.', sectionTitle: 'Stories', imageUrl: 'https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=560&h=360&q=75' }, { type: 'product', title: 'Print shop', copy: 'Selected images, printed to order.', sectionTitle: 'Prints', imageUrl: 'https://images.unsplash.com/photo-1497250681960-ef046c08a56e?auto=format&fit=crop&w=560&h=360&q=75' }],
  },
};

export const TEMPLATE_EXAMPLES = { ...SELL_EXAMPLES, ...LEGACY_EXAMPLES };

// Legacy examples were content-only; add a paid call and a free download so they show offers too.
const LEGACY_EXTRAS = [
  { type: 'booking', title: '1:1 call', copy: '30 minutes on Google Meet', access: 'paid', price: '1499', availability: { durationMinutes: 30 }, sectionTitle: 'Work with me' },
  { type: 'download', title: 'The starter kit', copy: 'Free PDF guide', access: 'lead', fileName: 'starter-kit.pdf', sectionTitle: 'Work with me' },
];

export function exampleContent(id) {
  const example = TEMPLATE_EXAMPLES[id];
  if (!example) return null;
  if (id in SELL_EXAMPLES) return example;
  const extras = LEGACY_EXTRAS.filter((extra) => !example.blocks.some((block) => block.type === extra.type));
  return { ...example, blocks: [...example.blocks, ...extras] };
}
