insert into substep_templates (stage, position, name) values
  ('리터칭 진행 중', 1, '1차 톤 보정'),
  ('리터칭 진행 중', 2, '도형 및 구도 리터칭'),
  ('리터칭 진행 중', 3, '포토샵 작업'),
  ('리터칭 진행 중', 4, '마무리 리터칭');

insert into settings (key, value) values
  ('threshold', '0.8'),
  ('overdue_days', '{"고객 셀렉본 수신 대기": 5}');

insert into check_kinds (kind, label) values
  ('payment', '결제 확인'),
  ('tax_invoice', '세금계산서 발행 완료');

-- 첫 관리자: 실행 전에 ADMIN_EMAIL_HERE를 실제 이메일로 바꾼다.
insert into members (email, name, is_admin) values (lower('ADMIN_EMAIL_HERE'), '관리자', true);
