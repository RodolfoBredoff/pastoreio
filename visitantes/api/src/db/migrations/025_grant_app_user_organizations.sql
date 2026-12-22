-- A API só lê organizations; quem cria Organizações é o create-org, com o papel admin (Req. 2.1).
-- Não há GRANT USAGE ON SCHEMA public: o DSQL recusa GRANT no schema public (0A000, "feature not
-- supported on system entity") e o public já dá USAGE a PUBLIC (nspacl `=U/pg_database_owner`).
GRANT SELECT ON organizations TO app_user;
