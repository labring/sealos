export type SemData = {
  version?: 1;
  channel: string;
  additionalInfo: {
    searchEngine?: string;
    semKeyword?: string;
    campaign?: string;
    utm_content?: string;
    utm_term?: string;
    landing_page?: string;
  };
};
