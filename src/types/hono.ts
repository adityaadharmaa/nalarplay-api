import type { User } from '@supabase/supabase-js';

export type AppVariables = {
  user: User;
  optionalUser: User | null;
};

export type AppEnv = {
  Variables: AppVariables;
};
