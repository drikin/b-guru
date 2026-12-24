-- 計測用のデータ（いつも同じ中身。使い捨ての DB だけに入れる）
SELECT setseed(0.42);
INSERT INTO users(user_id,email) SELECT 'u'||i,'u'||i||'@t.test' FROM generate_series(1,400) i;
INSERT INTO user_profiles(email,display_name) SELECT 'u'||i||'@t.test','会員 '||i FROM generate_series(1,300) i;
INSERT INTO sessions(token,email,expires_at) SELECT 'tok'||i,'u'||i||'@t.test',now()+interval '9 days' FROM generate_series(1,400) i;
INSERT INTO posts(author_email,author_name,text,created_at,club)
  SELECT 'u'||(1+floor(random()*300))||'@t.test','会員','投稿 '||i||E'\n'||repeat('カメラとガジェットの話をします。',1+(i%9))||CASE WHEN i%6=0 THEN E'\n\n- ひとつめ\n- **ふたつめ**\n- `code`' ELSE '' END,
         now()-(i||' minutes')::interval*25, CASE WHEN random()<.7 THEN 'camera' END FROM generate_series(1,8000) i;
INSERT INTO posts(author_email,author_name,text,created_at,parent_id)
  SELECT 'u'||(1+floor(random()*300))||'@t.test','会員',repeat('返信です。',1+(i%12)),now()-random()*interval '130 days',CASE WHEN i%5=0 THEN 20*(1+floor(random()*399)::int) ELSE 1+floor(random()*7999)::int END FROM generate_series(1,25000) i; -- 平均 3 件、20 件に 1 件は話が続いた投稿（+12 件ほど）
INSERT INTO post_images(post_id,url,sort_order) SELECT id,'/icon-512.png',0 FROM posts WHERE parent_id IS NULL AND id%4=0;
INSERT INTO post_read_state(email,post_id) SELECT 'u'||i||'@t.test',p.id FROM generate_series(1,60) i, posts p WHERE p.id>300;
INSERT INTO chat_messages(author_email,author_name,body,created_at) SELECT 'u'||(1+floor(random()*300))||'@t.test','会員','チャット '||i||' '||repeat('こんにちは',1+(i%8)),now()-((1500-i)||' seconds')::interval*40 FROM generate_series(1,1500) i;
INSERT INTO reactions(target_type,target_id,user_email,emoji) SELECT 'post',id,'u'||(1+floor(random()*300))||'@t.test','👍' FROM posts WHERE random()<.8;
INSERT INTO notifications(user_email,type,actor_email,actor_name,text,post_id,reply_id) SELECT 'u'||(1+(id%60))||'@t.test','reply','u5@t.test','会員','返信がつきました',id,id FROM posts WHERE id%3=0;
ANALYZE;
