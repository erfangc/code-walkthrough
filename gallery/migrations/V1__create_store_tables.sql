-- The schema the gallery trace is checked against: a small online store.
create table customers (
    customer_id   bigserial primary key,
    customer_name text not null
);

create table orders (
    order_id       bigserial primary key,
    customer_id    bigint not null references customers (customer_id),
    payment_method text   not null,
    status         text   not null
);

create table fulfillment_job_queue (
    job_id      bigserial primary key,
    customer_id bigint not null references customers (customer_id),
    kind        text   not null
);

create table shipments (
    shipment_id     bigserial primary key,
    customer_id     bigint not null references customers (customer_id),
    tracking_number text
);
