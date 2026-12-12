insert into auth.users (id) values ('aaaaaaaa-0000-0000-0000-000000000001'), ('bbbbbbbb-0000-0000-0000-000000000002');
insert into public.creator_storefronts (id, handle, display_name, bio, blocks, published, published_handle, published_display_name, published_bio, published_theme, published_blocks)
values
 ('aaaaaaaa-0000-0000-0000-000000000001', 'alpha', 'Alpha', '', '[{"id":"profile","type":"hero","title":"Alpha","copy":"","active":true},{"id":"book1","type":"booking","title":"Chat","active":true,"access":"free","availability":{"timezone":"UTC","durationMinutes":30,"weekly":[{"day":1,"enabled":true,"start":"00:00","end":"23:30"},{"day":2,"enabled":true,"start":"00:00","end":"23:30"},{"day":3,"enabled":true,"start":"00:00","end":"23:30"},{"day":4,"enabled":true,"start":"00:00","end":"23:30"},{"day":5,"enabled":true,"start":"00:00","end":"23:30"},{"day":6,"enabled":true,"start":"00:00","end":"23:30"},{"day":7,"enabled":true,"start":"00:00","end":"23:30"}]}}]',
  true, 'alpha', 'Alpha', '', 'paper', null),
 ('bbbbbbbb-0000-0000-0000-000000000002', 'beta', 'Beta', '', '[]', false, null, null, null, null, null);
update public.creator_storefronts set published_blocks = blocks where id = 'aaaaaaaa-0000-0000-0000-000000000001';
